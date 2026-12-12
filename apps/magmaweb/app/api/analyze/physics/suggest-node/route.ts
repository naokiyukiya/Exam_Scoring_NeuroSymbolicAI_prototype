import { NextRequest, NextResponse } from 'next/server';
import {
  suggestAndAddTheoremNode,
  SuggestNodeInput,
} from '../../../../../lib/physicsEmbedding';

// 初回は41定理のベクトル化を行うためタイムアウトを60秒に設定
export const maxDuration = 60;

// ==========================================
// GET: ブラウザでURLを開くだけで動作確認できるテスト用エンドポイント
// 例: /api/analyze/physics/suggest-node
// 例: /api/analyze/physics/suggest-node?problem=あらい斜面を物体が滑り落ちている&target=動摩擦力
// ==========================================
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const customProblem = searchParams.get('problem');

    const problemText =
      customProblem ||
      'なめらかな斜面上を、質量mの物体が静かに滑り落ちている。斜面の傾きはθである。';
    const targetQuestion = searchParams.get('target') || '物体の加速度a';

    // カスタム問題が指定された場合は、固定の「斜面」条件やエラー文を混ぜない
    const conditions = customProblem
      ? (searchParams.get('conditions')?.split(',') ?? [])
      : ['摩擦なし', '斜面の傾きθ'];

    const errorLabel =
      searchParams.get('error') ||
      (customProblem
        ? `${targetQuestion}を求めるための関係式が不足している`
        : '斜面方向の加速度を求める式が不足している');

    const sampleInput: SuggestNodeInput = {
      problemInfo: {
        problemText,
        conditions,
        targetQuestion,
      },
      verifiedDag: {
        nodes: [
          {
            id: 'p1',
            type: 'proposition',
            label: '問題文から初期条件を読み取った',
          },
          {
            id: 'inf1',
            type: 'inference',
            label: errorLabel,
            verification_status: 'error',
          },
        ],
        edges: [{ from: 'p1', to: 'inf1' }],
      },
    };

    const result = await suggestAndAddTheoremNode(sampleInput);

    return NextResponse.json({
      mode: 'GET_SAMPLE_TEST',
      ...result,
    });
  } catch (err: any) {
    console.error('[suggest-node GET error]:', err);
    return NextResponse.json(
      { error: '共通埋め込みのテスト実行に失敗しました', details: err?.message || String(err) },
      { status: 500 }
    );
  }
}