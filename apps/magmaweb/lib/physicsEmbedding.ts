import { GoogleGenAI } from '@google/genai';
import physicsData from './constants/physics.json';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });

// ==========================================
// 1. 型定義
// ==========================================
export interface DagNode {
  id: string;
  type: 'proposition' | 'inference' | 'theorem';
  label: string;
  math_expr?: string;
  verification_status?: string;
}

export interface DagEdge {
  from: string;
  to: string;
}

export interface ProblemInfo {
  problemText: string;       // 問題文のテキストまたは要約
  conditions?: string[];     // 問題文から読み取れる条件
  targetQuestion?: string;   // 求めたい量
}

export interface SuggestNodeInput {
  problemInfo: ProblemInfo;
  verifiedDag: {
    nodes: DagNode[];
    edges: DagEdge[];
  };
  targetNodeId?: string;
}

interface CachedTheoremVector {
  id: string;
  name: string;
  embeddingText: string;
  vector: number[];
}

// 定理ベクトルをメモリにキャッシュ（2回目以降の検索を高速化）
let cachedTheoremVectors: CachedTheoremVector[] | null = null;

// ==========================================
// 2. physics.json の1定理を「埋め込み用テキスト」に変換
// ==========================================
function formatTheoremForEmbedding(thm: any): string {
  const parts: string[] = [];

  if (thm.name) parts.push(`定理名: ${thm.name}`);
  if (thm.description) parts.push(`説明: ${thm.description}`);

  // prompt_data の中身（変数の意味・入出力など）もテキスト化して精度を高める
  const pd = thm.prompt_data;
  if (pd) {
    if (pd.type) parts.push(`種別: ${pd.type}`);
    if (pd.variables && typeof pd.variables === 'object') {
      const varDesc = Object.entries(pd.variables)
        .map(([k, v]) => `${k}(${v})`)
        .join('、');
      parts.push(`関係する物理量: ${varDesc}`);
    }
    if (pd.inputs) parts.push(`入力: ${JSON.stringify(pd.inputs)}`);
    if (pd.outputs) parts.push(`出力: ${JSON.stringify(pd.outputs)}`);
  }

  return parts.join('\n');
}

// ==========================================
// 3. ベクトル化 & コサイン類似度
// ==========================================
async function getEmbedding(text: string): Promise<number[]> {
  const response = await ai.models.embedContent({
    model: 'gemini-embedding-2',
    contents: text,
  });
  return response.embeddings?.[0]?.values ?? [];
}

function cosineSimilarity(vecA: number[], vecB: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// physics.json の全定理をベクトル化してキャッシュする
async function getTheoremVectors(): Promise<CachedTheoremVector[]> {
  if (cachedTheoremVectors) return cachedTheoremVectors;

  const theoremsList: any[] = (physicsData as any).theorems || [];

  cachedTheoremVectors = await Promise.all(
    theoremsList.map(async (thm) => {
      const embeddingText = formatTheoremForEmbedding(thm);
      const vector = await getEmbedding(embeddingText);
      return {
        id: thm.id,
        name: thm.name,
        embeddingText,
        vector,
      };
    })
  );

  return cachedTheoremVectors;
}

// ==========================================
// 4. 問題情報 + 検証済みDAG → 検索クエリ生成
// ==========================================
function buildSearchQuery(input: SuggestNodeInput): string {
  const { problemInfo, verifiedDag } = input;

  const existingProps = verifiedDag.nodes
    .filter((n) => n.type === 'proposition')
    .map((n) => n.math_expr || n.label);

  const errorSteps = verifiedDag.nodes
    .filter((n) => n.type === 'inference' && n.verification_status === 'error')
    .map((n) => n.label);

  return [
    `【問題文】${problemInfo.problemText}`,
    problemInfo.conditions?.length ? `【条件】${problemInfo.conditions.join('、')}` : '',
    problemInfo.targetQuestion ? `【求めたいもの】${problemInfo.targetQuestion}` : '',
    existingProps.length ? `【現在のDAGの式・命題】${existingProps.join(' / ')}` : '',
    errorSteps.length ? `【検証で不足・誤りとなった箇所】${errorSteps.join(' / ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ==========================================
// 5. メイン関数：共通埋め込みで定理を選び、DAGへノード追加して返す
// ==========================================
export async function suggestAndAddTheoremNode(input: SuggestNodeInput) {
  const { verifiedDag, targetNodeId } = input;

  const usedTheoremNames = new Set(
    verifiedDag.nodes.filter((n) => n.type === 'theorem').map((n) => n.label)
  );

  const queryText = buildSearchQuery(input);
  const [queryVector, theoremVectors] = await Promise.all([
    getEmbedding(queryText),
    getTheoremVectors(),
  ]);

  const ranked = theoremVectors
    .map((thm) => ({
      id: thm.id,
      name: thm.name,
      score: Number(cosineSimilarity(queryVector, thm.vector).toFixed(4)),
      alreadyUsed: usedTheoremNames.has(thm.name),
    }))
    .sort((a, b) => b.score - a.score);

  const selected = ranked.find((t) => !t.alreadyUsed) || null;

  if (!selected) {
    return {
      addedNode: null,
      ranking: ranked.slice(0, 5), // 上位5件を返す
      updatedDag: verifiedDag,
      queryUsed: queryText,
    };
  }

  const newNodeId = `t_emb_${verifiedDag.nodes.length + 1}`;
  const newNode: DagNode = {
    id: newNodeId,
    type: 'theorem',
    label: selected.name,
  };

  const connectToId =
    targetNodeId ||
    verifiedDag.nodes.find((n) => n.type === 'inference' && n.verification_status === 'error')?.id ||
    verifiedDag.nodes[verifiedDag.nodes.length - 1]?.id;

  const updatedNodes = [...verifiedDag.nodes, newNode];
  const updatedEdges = connectToId
    ? [...verifiedDag.edges, { from: newNodeId, to: connectToId }]
    : [...verifiedDag.edges];

  return {
    addedNode: newNode,
    selectedTheorem: selected,
    ranking: ranked.slice(0, 5), // 上位5件を確認用に返す
    updatedDag: {
      nodes: updatedNodes,
      edges: updatedEdges,
    },
    queryUsed: queryText,
  };
}