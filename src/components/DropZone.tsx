import { FileVideo, FolderPlus, UploadCloud } from "lucide-react";

interface DropZoneProps {
  hasTasks: boolean;
  isDraggingOver: boolean;
  onPickFiles: () => void;
}

export function DropZone({
  hasTasks,
  isDraggingOver,
  onPickFiles,
}: DropZoneProps) {
  if (hasTasks) {
    return (
      <section
        aria-label="视频文件拖放区"
        className={`flex w-full items-center justify-between gap-4 rounded-[22px] border border-dashed px-5 py-4 text-left transition ${
          isDraggingOver
            ? "border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-500/10"
            : "border-slate-300/90 bg-white hover:border-blue-300 dark:border-slate-700/80 dark:bg-[#161a22] dark:hover:border-blue-500/50"
        }`}
      >
        <div className="flex items-center gap-3.5">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition ${
              isDraggingOver
                ? "bg-blue-600/12 text-blue-600 dark:bg-blue-500/20 dark:text-blue-400"
                : "bg-[#f5f6f8] text-slate-500 dark:bg-[#1e232d] dark:text-slate-400"
            }`}
          >
            <FolderPlus className="h-5 w-5" />
          </div>
          <div>
            <p className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
              {isDraggingOver
                ? "松开鼠标即可添加到压缩队列"
                : "继续拖拽视频到此处，或点击右侧按钮添加"}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
              支持 MP4 / MOV / MKV / AVI / WEBM 批量导入，兼容中文、空格与 Emoji
              路径
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onPickFiles}
          className="shrink-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-blue-600 transition hover:border-blue-200 hover:bg-blue-50/70 dark:border-slate-700 dark:bg-[#1e232d] dark:text-blue-400 dark:hover:border-blue-500/40 dark:hover:bg-blue-500/10"
        >
          添加视频
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label="视频文件拖放区"
      className={`flex min-h-[380px] w-full flex-col items-center justify-center rounded-[28px] border border-dashed p-12 text-center transition ${
        isDraggingOver
          ? "border-blue-500 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-500/10"
          : "border-slate-300/85 bg-white dark:border-slate-800 dark:bg-[#161a22]"
      }`}
    >
      <div
        className={`flex h-16 w-16 items-center justify-center rounded-3xl transition ${
          isDraggingOver
            ? "bg-blue-600 text-white"
            : "bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400"
        }`}
      >
        {isDraggingOver ? (
          <UploadCloud className="h-7 w-7 animate-bounce" />
        ) : (
          <FileVideo className="h-7 w-7" />
        )}
      </div>

      <h3 className="mt-6 text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
        {isDraggingOver ? "松手立即解析视频信息" : "拖拽视频文件到这里开始压缩"}
      </h3>
      <p className="mt-2 max-w-md text-xs leading-relaxed text-slate-400 dark:text-slate-500">
        支持单文件或批量拖入。所有解析、转码与画质对比均在本机离线完成，不上传任何媒体数据。
      </p>

      <button
        type="button"
        onClick={onPickFiles}
        className="mt-6 inline-flex items-center gap-2 rounded-2xl bg-blue-600 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
      >
        <FolderPlus className="h-4 w-4" />
        浏览本地视频
      </button>

      <div className="mt-6 flex flex-wrap justify-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500">
        {["MP4", "MOV", "MKV", "AVI", "WEBM", "M4V", "TS"].map((ext) => (
          <span
            key={ext}
            className="rounded-lg bg-[#f5f6f8] px-2.5 py-1 font-mono dark:bg-[#1e232d]"
          >
            {ext}
          </span>
        ))}
      </div>
    </section>
  );
}
