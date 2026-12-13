import { useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Maximize2,
  Minimize2,
  Pause,
  RefreshCw,
  X,
} from 'lucide-react';
import { formatBytes } from '../lib/format';
import { FileTypeIcon } from './FileIcon';
import { detectFileCategory } from '../lib/format';

export interface TransferQueueItem {
  id: string;
  file: File;
  folderId: string | null;
  name: string;
  sizeBytes: number;
  loadedBytes: number;
  status: 'uploading' | 'success' | 'error';
  progressPct: number;
  error?: string;
}

interface TransfersPanelProps {
  queue: TransferQueueItem[];
  minimized: boolean;
  expandedModal: boolean;
  onToggleMinimized: () => void;
  onSetExpandedModal: (expanded: boolean) => void;
  onRetryItem: (id: string) => void;
  onCancelAll: () => void;
  onCloseDrawer: () => void;
}

function EmptyTransfersGraphic() {
  return (
    <svg width="78" height="84" viewBox="0 0 78 84" fill="none" aria-hidden="true">
      <polygon points="39,58 68,44 39,30 10,44" fill="#3A3A3A" />
      <polygon points="10,44 39,58 39,65 10,51" fill="#222222" />
      <polygon points="68,44 39,58 39,65 68,51" fill="#2B2B2B" />
      <polygon points="39,46 58,37 39,28 20,37" fill="#5D509C" />
      <polygon points="20,37 39,46 39,53 20,44" fill="#463B7A" />
      <polygon points="39,34 57,25 39,16 21,25" fill="#EE3237" />
      <polygon points="21,25 39,34 39,42 21,33" fill="#B91C1C" />
      <polygon points="39,20 55,12 39,4 23,12" fill="#E3CEAA" />
      <polygon points="23,12 39,20 39,26 23,18" fill="#C7AD82" />
    </svg>
  );
}

export function TransfersPanel({
  queue,
  minimized,
  expandedModal,
  onToggleMinimized,
  onSetExpandedModal,
  onRetryItem,
  onCancelAll,
  onCloseDrawer,
}: TransfersPanelProps) {
  const [activeTab, setActiveTab] = useState<'transfers' | 'completed'>('transfers');

  if (queue.length === 0 && !expandedModal) return null;

  const activeItems = queue.filter((q) => q.status === 'uploading' || q.status === 'error');
  const completedItems = queue.filter((q) => q.status === 'success');
  const uploadingCount = queue.filter((q) => q.status === 'uploading').length;

  const totalLoadedBytes = activeItems.reduce(
    (sum, item) => sum + (item.status === 'uploading' ? item.loadedBytes : 0),
    0
  );
  const totalActiveBytes = activeItems.reduce((sum, item) => sum + item.sizeBytes, 0);

  const visibleItems = activeTab === 'transfers' ? activeItems : completedItems;

  const renderItemRow = (item: TransferQueueItem) => {
    const category = detectFileCategory(item.file.type || '', item.name);
    return (
      <div key={item.id} className="px-4 py-2.5 border-b border-[#282828] space-y-1.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <ArrowUp
              size={14}
              className={
                item.status === 'error'
                  ? 'text-[#F87171] shrink-0'
                  : item.status === 'success'
                    ? 'text-[#22C55E] shrink-0'
                    : 'text-[#CCCCCC] shrink-0'
              }
            />
            <FileTypeIcon category={category} name={item.name} size={18} />
            <span className="text-[13px] font-medium text-white truncate">{item.name}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[12px] text-[#A3A3A3] tabular-nums">
              {item.status === 'uploading'
                ? `${formatBytes(item.loadedBytes)} / ${formatBytes(item.sizeBytes)}`
                : item.status === 'success'
                  ? formatBytes(item.sizeBytes)
                  : 'Failed'}
            </span>
            {item.status === 'success' && <CheckCircle2 size={14} className="text-[#22C55E]" />}
            {item.status === 'error' && (
              <button
                type="button"
                onClick={() => onRetryItem(item.id)}
                title="Retry upload"
                aria-label={`Retry uploading ${item.name}`}
                className="p-0.5 rounded text-[#F87171] hover:text-white hover:bg-[#323232]"
              >
                <RefreshCw size={13} />
              </button>
            )}
          </div>
        </div>

        {item.status === 'uploading' && (
          <div className="w-full h-[3px] bg-[#303030] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#EE3237] transition-all duration-150"
              style={{ width: `${Math.max(4, item.progressPct)}%` }}
            />
          </div>
        )}

        {item.status === 'error' && item.error && (
          <p className="text-[11px] text-[#FCA5A5] flex items-center gap-1 break-words pl-5">
            <AlertCircle size={12} className="shrink-0" />
            <span>{item.error}</span>
          </p>
        )}
      </div>
    );
  };

  const tabsHeader = (
    <div className="px-4 pt-1 border-b border-[#2B2B2B] flex items-center gap-6 shrink-0">
      <button
        type="button"
        onClick={() => setActiveTab('transfers')}
        className={`pb-2.5 text-[14px] font-semibold inline-flex items-center gap-2 border-b-2 transition-colors ${
          activeTab === 'transfers'
            ? 'text-white border-[#EE3237]'
            : 'text-[#A3A3A3] border-transparent hover:text-white'
        }`}
      >
        <span>Transfers</span>
        {activeItems.length > 0 && (
          <span className="px-1.5 py-0.5 rounded-[4px] bg-[#38BDF8] text-[#0D0D0D] text-[11px] font-bold tabular-nums leading-none">
            {activeItems.length}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => setActiveTab('completed')}
        className={`pb-2.5 text-[14px] font-semibold inline-flex items-center gap-2 border-b-2 transition-colors ${
          activeTab === 'completed'
            ? 'text-white border-[#EE3237]'
            : 'text-[#A3A3A3] border-transparent hover:text-white'
        }`}
      >
        <span>Completed</span>
        {completedItems.length > 0 && (
          <span className="text-[11.5px] text-[#8E8E8E] tabular-nums">
            {completedItems.length}
          </span>
        )}
      </button>
    </div>
  );

  if (expandedModal) {
    return (
      <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
        <div className="w-full max-w-[780px] h-[min(86dvh,540px)] bg-[#1D1D1D] border border-[#323232] rounded-[10px] shadow-2xl flex flex-col overflow-hidden">
          <div className="px-5 pt-4 flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSetExpandedModal(false)}
              title="Minimize to corner"
              aria-label="Minimize transfers dialog"
              className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2B2B2B]"
            >
              <Minimize2 size={17} />
            </button>
            <button
              type="button"
              onClick={() => {
                onSetExpandedModal(false);
                if (uploadingCount === 0) onCloseDrawer();
              }}
              title="Close"
              aria-label="Close transfers dialog"
              className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2B2B2B]"
            >
              <X size={18} />
            </button>
          </div>

          {tabsHeader}

          <div className="flex-1 overflow-y-auto">
            {visibleItems.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                <EmptyTransfersGraphic />
                <p className="mt-4 text-[16px] font-bold text-white">
                  {activeTab === 'transfers'
                    ? 'No transfers in progress'
                    : 'No completed transfers yet'}
                </p>
              </div>
            ) : (
              visibleItems.map(renderItemRow)
            )}
          </div>

          {activeItems.length > 0 && (
            <div className="px-5 py-3 bg-[#191919] border-t border-[#2B2B2B] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 text-[12.5px] text-[#B5B5B5] tabular-nums">
                <span>
                  {formatBytes(totalLoadedBytes)} / {formatBytes(totalActiveBytes)}
                </span>
                <ArrowUpCircle size={15} className="text-[#A3A3A3]" />
              </div>

              {uploadingCount > 0 ? (
                <button
                  type="button"
                  onClick={onCancelAll}
                  className="text-[12.5px] font-semibold text-[#EE3237] hover:text-[#FCA5A5] inline-flex items-center gap-1"
                >
                  <X size={14} />
                  <span>Cancel all</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onSetExpandedModal(false);
                    onCloseDrawer();
                  }}
                  className="text-[12.5px] font-semibold text-[#D4D4D4] hover:text-white"
                >
                  Clear list
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="fixed bottom-4 left-4 right-4 md:left-auto md:right-5 z-50 md:w-[390px] bg-[#1D1D1D] border border-[#343434] rounded-[10px] shadow-2xl overflow-hidden flex flex-col">
      {/* Top Window Bar */}
      <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-end gap-1.5 bg-[#1D1D1D]">
        <button
          type="button"
          onClick={() => onSetExpandedModal(true)}
          title="Expand transfers"
          aria-label="Expand transfers modal"
          className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2B2B2B]"
        >
          <Maximize2 size={15} />
        </button>
        <button
          type="button"
          onClick={onToggleMinimized}
          title={minimized ? 'Expand' : 'Minimize'}
          aria-label={minimized ? 'Expand transfers drawer' : 'Minimize transfers drawer'}
          className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2B2B2B]"
        >
          {minimized ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {uploadingCount === 0 && (
          <button
            type="button"
            onClick={onCloseDrawer}
            title="Close"
            aria-label="Close transfers drawer"
            className="p-1.5 rounded text-[#D4D4D4] hover:text-white hover:bg-[#2B2B2B]"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {tabsHeader}

      {!minimized && (
        <>
          <div className="h-[190px] overflow-y-auto">
            {visibleItems.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-4 text-center">
                <p className="text-[13px] font-medium text-[#8E8E8E]">
                  {activeTab === 'transfers'
                    ? 'No active uploads right now'
                    : 'No completed transfers yet'}
                </p>
              </div>
            ) : (
              visibleItems.map(renderItemRow)
            )}
          </div>

          <div className="px-4 py-2.5 bg-[#1A1A1A] border-t border-[#2B2B2B] flex items-center justify-between gap-2 text-[12px]">
            <div className="flex items-center gap-1.5 text-[#A3A3A3] tabular-nums">
              <span>
                {formatBytes(totalLoadedBytes)} / {formatBytes(totalActiveBytes)}
              </span>
              <ArrowUpCircle size={14} />
            </div>

            <div className="flex items-center gap-3">
              {uploadingCount > 0 ? (
                <>
                  <span className="text-[#8E8E8E] inline-flex items-center gap-1 select-none">
                    <Pause size={12} />
                    <span>{uploadingCount} active</span>
                  </span>
                  <button
                    type="button"
                    onClick={onCancelAll}
                    className="font-semibold text-[#EE3237] hover:text-[#FCA5A5] inline-flex items-center gap-1"
                  >
                    <X size={13} />
                    <span>Cancel all</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onCloseDrawer}
                  className="font-semibold text-[#D4D4D4] hover:text-white"
                >
                  Clear all
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
