import { parseTimelineFiles } from '../utils/timelineParser';

export interface WorkerRequest {
  files: File[];
}

export type WorkerMessage =
  | { type: 'progress'; stage: string; percent: number }
  | { type: 'result'; data: ReturnType<typeof parseTimelineFiles> }
  | { type: 'error'; message: string };

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  try {
    const { files } = event.data;
    if (!files || files.length === 0) {
      self.postMessage({ type: 'error', message: 'ファイルが選択されていません。' } satisfies WorkerMessage);
      return;
    }

    const entries: Array<{ name: string; data: unknown }> = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      self.postMessage({
        type: 'progress',
        stage: `ファイルを読み込み中 (${i + 1}/${files.length}): ${file.name}`,
        percent: Math.round(((i + 0.3) / files.length) * 60),
      } satisfies WorkerMessage);

      const text = await file.text();
      self.postMessage({
        type: 'progress',
        stage: `JSONを展開中 (${i + 1}/${files.length})...`,
        percent: Math.round(((i + 0.8) / files.length) * 60),
      } satisfies WorkerMessage);

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`「${file.name}」のJSON形式が破損しているか、無効なファイルです。`);
      }

      entries.push({ name: file.name, data: parsed });
    }

    self.postMessage({
      type: 'progress',
      stage: '移動履歴と滞在データを解析中...',
      percent: 78,
    } satisfies WorkerMessage);

    const data = parseTimelineFiles(entries);

    if (data.visits.length === 0 && data.activities.length === 0 && data.paths.length === 0) {
      throw new Error('有効な滞在履歴または移動履歴が見つかりませんでした。ファイル内容をご確認ください。');
    }

    self.postMessage({
      type: 'progress',
      stage: '解析完了',
      percent: 100,
    } satisfies WorkerMessage);

    self.postMessage({ type: 'result', data } satisfies WorkerMessage);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'ファイルの解析中に予期しないエラーが発生しました。';
    self.postMessage({ type: 'error', message } satisfies WorkerMessage);
  }
};
