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

// 定理ベクトルをメモリにキャッシュ
let cachedTheoremVectors: CachedTheoremVector[] | null = null;

// ==========================================
// 2. 【改善②】JSON記号ノイズを消し、自然な日本語テキストに変換
// ==========================================
function formatTheoremForEmbedding(thm: any): string {
  const parts: string[] = [];

  if (thm.name) {
    parts.push(`物理の法則・定理: ${thm.name}`);
  }
  if (thm.description) {
    parts.push(`概要: ${thm.description}`);
  }

  const pd = thm.prompt_data;
  if (pd) {
    // 変数の日本語説明だけを抽出（記号ノイズを除去）
    if (pd.variables && typeof pd.variables === 'object') {
      const varMeanings = Object.values(pd.variables)
        .filter((v): v is string => typeof v === 'string')
        .join('、');
      if (varMeanings) {
        parts.push(`扱う物理量: ${varMeanings}`);
      }
    }

    // 適用条件やトリガー文言があれば自然な日本語として追加
    if (Array.isArray(pd.conditions) && pd.conditions.length > 0) {
      parts.push(`適用条件: ${pd.conditions.join('、')}`);
    } else if (typeof pd.condition === 'string') {
      parts.push(`適用条件: ${pd.condition}`);
    }

    // 出力のキー名などから何が求まるかを補足（JSON記号は使わない）
    if (pd.outputs && typeof pd.outputs === 'object') {
      const outputKeys = Object.keys(pd.outputs).join('、');
      if (outputKeys) {
        parts.push(`導出できる項目: ${outputKeys}`);
      }
    }
  }

  return parts.join('\n');
}

// ==========================================
// 3. 【改善①】検索専用モード (taskType) を指定してベクトル化
// ==========================================
async function getEmbedding(
  text: string,
  taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY',
  title?: string
): Promise<number[]> {
  const config: Record<string, any> = { taskType };
  if (taskType === 'RETRIEVAL_DOCUMENT' && title) {
    config.title = title;
  }

  const response = await ai.models.embedContent({
    model: 'gemini-embedding-2',
    contents: text,
    config,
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

// physics.json の全定理を RETRIEVAL_DOCUMENT としてベクトル化＆キャッシュ
async function getTheoremVectors(): Promise<CachedTheoremVector[]> {
  if (cachedTheoremVectors) return cachedTheoremVectors;

  const theoremsList: any[] = (physicsData as any).theorems || [];

  cachedTheoremVectors = await Promise.all(
    theoremsList.map(async (thm) => {
      const embeddingText = formatTheoremForEmbedding(thm);
      const vector = await getEmbedding(embeddingText, 'RETRIEVAL_DOCUMENT', thm.name);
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
// 4. 【改善③】検索クエリの重み付けを変更
//    「不足している推論」と「求めたいもの」を最優先にし、既出の数式ノイズを除外
// ==========================================
function buildSearchQuery(input: SuggestNodeInput): string {
  const { problemInfo, verifiedDag } = input;

  const errorSteps = verifiedDag.nodes
    .filter((n) => n.type === 'inference' && n.verification_status === 'error')
    .map((n) => n.label);

  return [
    // 最優先: 今まさに不足しているステップと求めたい物理量
    errorSteps.length
      ? `次に適用すべき物理法則の課題: ${errorSteps.join('、')}`
      : '',
    problemInfo.targetQuestion
      ? `最終的に求めたい物理量: ${problemInfo.targetQuestion}`
      : '',
    // 補足: 問題文の物理的状況と条件
    `問題の状況: ${problemInfo.problemText}`,
    problemInfo.conditions?.length
      ? `条件: ${problemInfo.conditions.join('、')}`
      : '',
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

  // クエリ側は RETRIEVAL_QUERY としてベクトル化
  const [queryVector, theoremVectors] = await Promise.all([
    getEmbedding(queryText, 'RETRIEVAL_QUERY'),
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
      ranking: ranked.slice(0, 5),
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
    ranking: ranked.slice(0, 5),
    updatedDag: {
      nodes: updatedNodes,
      edges: updatedEdges,
    },
    queryUsed: queryText,
  };
}