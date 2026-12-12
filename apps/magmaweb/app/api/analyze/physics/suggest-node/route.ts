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

    // URLパラメータがなければデフォルトのサンプル問題でテストする
    const problemText =
      searchParams.get('problem') ||
      'なめらかな斜面上を、質量mの物体が静かに滑り落ちている。斜面の傾きはθである。';
    const targetQuestion = searchParams.get('target') || '物体の加速度a';

    const sampleInput: SuggestNodeInput = {
      problemInfo: {
        problemText,
        conditions: ['摩擦なし', '斜面の傾きθ'],
        targetQuestion,
      },
      verifiedDag: {
        nodes: [
          {
            id: 'p1',
            type: 'proposition',
            label: '質量mの物体に重力mgと垂直抗力Nがはたらく',
            math_expr: 'W = m * g',
          },
          {
            id: 'inf1',
            type: 'inference',
            label: '斜面方向の加速度を求める式が不足している',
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

// ==========================================
// POST: 任意の「問題情報 + 検証済みDAG」を送ってテストする本番互換エンドポイント
// ==========================================
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as SuggestNodeInput;

    if (!body?.problemInfo?.problemText || !body?.verifiedDag?.nodes) {
      return NextResponse.json(
        { error: 'problemInfo.problemText と verifiedDag.nodes が必要です' },
        { status: 400 }
      );
    }

    const result = await suggestAndAddTheoremNode(body);

    return NextResponse.json({
      mode: 'POST_CUSTOM_INPUT',
      ...result,
    });
  } catch (err: any) {
    console.error('[suggest-node POST error]:', err);
    return NextResponse.json(
      { error: '共通埋め込みの実行に失敗しました', details: err?.message || String(err) },
      { status: 500 }
    );
  }
}