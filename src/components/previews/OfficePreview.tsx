import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, FileText } from 'lucide-react';
import { OfficePreviewPayload, parseOfficeDocumentBuffer } from '../../lib/officePreview';

function columnIndexToLetters(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function OfficePreview({
  url,
  fileName,
  mimeType = '',
  onDownload,
  compact = false,
}: {
  url: string;
  fileName: string;
  mimeType?: string;
  onDownload?: () => void;
  compact?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<OfficePreviewPayload | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPayload(null);
    setActiveSheetIdx(0);
    setActiveSlideIdx(0);

    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error('Unable to download document for preview.');
        }
        const buffer = await res.arrayBuffer();
        const parsed = await parseOfficeDocumentBuffer(buffer, fileName, mimeType);
        if (active) setPayload(parsed);
      } catch {
        if (active) {
          setPayload({
            kind: 'unsupported',
            reason: 'Unable to load this Office document for inline preview.',
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [url, fileName, mimeType]);

  if (loading) {
    return <p className="text-[13.5px] text-[#A3A3A3]">Preparing document preview...</p>;
  }

  if (!payload || payload.kind === 'unsupported') {
    return (
      <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
        <div className="flex justify-center mb-3">
          <FileText size={40} className="text-[#60A5FA]" />
        </div>
        <p className="text-[14px] font-semibold text-white mb-1 break-all">{fileName}</p>
        <p className="text-[13px] text-[#9A9A9A] mb-5">
          {payload?.reason || 'Inline preview is unavailable for this document.'}
        </p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
          >
            <Download size={15} />
            <span>Download file</span>
          </button>
        )}
      </div>
    );
  }

  if (payload.kind === 'word') {
    return (
      <div
        className={`w-full max-w-4xl bg-[#161616] border border-[#2C2C2C] rounded-[6px] flex flex-col overflow-hidden select-text ${
          compact ? 'h-[420px]' : 'h-full'
        }`}
      >
        <div className="px-4 py-2 bg-[#1D1D1D] border-b border-[#2C2C2C] flex items-center justify-between text-[12px] text-[#A3A3A3] shrink-0">
          <span>Word Document Preview (Read-Only)</span>
          <span className="truncate max-w-[240px] text-[#D4D4D4]">{fileName}</span>
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-[#111111]">
          <div
            className="mx-auto max-w-3xl bg-white text-[#1A1A1A] rounded-[4px] p-6 sm:p-10 shadow-xl text-[14.5px] leading-relaxed [&_h1]:text-[24px] [&_h1]:font-bold [&_h1]:mb-3 [&_h2]:text-[19px] [&_h2]:font-bold [&_h2]:mt-5 [&_h2]:mb-2 [&_h3]:text-[16px] [&_h3]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1.5 [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:mb-3 [&_table]:w-full [&_table]:border-collapse [&_table]:my-4 [&_th]:border [&_th]:border-[#D4D4D4] [&_th]:bg-[#F3F4F6] [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_td]:border [&_td]:border-[#D4D4D4] [&_td]:px-2.5 [&_td]:py-1.5 [&_a]:text-[#2563EB] [&_a]:underline [&_blockquote]:border-l-4 [&_blockquote]:border-[#D4D4D4] [&_blockquote]:pl-4 [&_blockquote]:italic"
            // Strictly sanitized with DOMPurify tag/attribute/URI allowlist in officePreview.ts
            dangerouslySetInnerHTML={{ __html: payload.sanitizedHtml }}
          />
        </div>
      </div>
    );
  }

  if (payload.kind === 'excel') {
    const activeSheet = payload.sheets[activeSheetIdx] || payload.sheets[0];
    const colCount = activeSheet.rows[0]?.length || 1;
    return (
      <div
        className={`w-full max-w-5xl bg-[#161616] border border-[#2C2C2C] rounded-[6px] flex flex-col overflow-hidden select-text ${
          compact ? 'h-[420px]' : 'h-full'
        }`}
      >
        <div className="px-3.5 py-2 bg-[#1D1D1D] border-b border-[#2C2C2C] flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {payload.sheets.map((sheet, idx) => (
              <button
                key={`${sheet.name}-${idx}`}
                type="button"
                onClick={() => setActiveSheetIdx(idx)}
                className={`h-[28px] px-3 rounded text-[12px] font-medium whitespace-nowrap transition-colors ${
                  idx === activeSheetIdx
                    ? 'bg-white text-[#141414] font-semibold'
                    : 'bg-[#262626] hover:bg-[#323232] text-[#D4D4D4]'
                }`}
              >
                {sheet.name}
              </button>
            ))}
          </div>
          {activeSheet.truncatedRows && (
            <span className="text-[11.5px] text-[#FBBF24]">
              Showing first 400 rows — download for full sheet
            </span>
          )}
        </div>

        <div className="flex-1 overflow-auto bg-[#121212]">
          {activeSheet.rows.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-[#8E8E8E]">
              This worksheet is empty.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead className="sticky top-0 z-10 bg-[#1E1E1E]">
                <tr className="border-b border-[#323232] text-[#A3A3A3]">
                  <th className="w-10 px-2 py-1.5 text-center border-r border-[#2B2B2B] font-normal select-none">
                    #
                  </th>
                  {Array.from({ length: colCount }).map((_, cIdx) => (
                    <th
                      key={cIdx}
                      className="px-3 py-1.5 border-r border-[#2B2B2B] font-medium min-w-[90px]"
                    >
                      {columnIndexToLetters(cIdx)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeSheet.rows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className="border-b border-[#202020] hover:bg-[#1A1A1A] text-[#E5E5E5]"
                  >
                    <td className="px-2 py-1.5 text-center text-[11px] text-[#737373] border-r border-[#242424] tabular-nums select-none">
                      {rIdx + 1}
                    </td>
                    {row.map((cell, cIdx) => (
                      <td
                        key={cIdx}
                        className="px-3 py-1.5 border-r border-[#202020] max-w-[260px] truncate"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  // PowerPoint (.pptx)
  const slides = payload.slides;
  const slide = slides[activeSlideIdx] || slides[0];
  return (
    <div
      className={`w-full max-w-4xl bg-[#161616] border border-[#2C2C2C] rounded-[6px] flex flex-col overflow-hidden select-text ${
        compact ? 'h-[420px]' : 'h-full'
      }`}
    >
      <div className="px-3.5 py-2 bg-[#1D1D1D] border-b border-[#2C2C2C] flex items-center justify-between gap-2 shrink-0">
        <span className="text-[12px] text-[#A3A3A3]">
          Presentation · Slide {slide.slideNumber} of {slides.length}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={activeSlideIdx <= 0}
            onClick={() => setActiveSlideIdx((i) => Math.max(0, i - 1))}
            aria-label="Previous slide"
            className="p-1.5 rounded bg-[#262626] hover:bg-[#323232] text-[#E5E5E5] disabled:opacity-35"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            disabled={activeSlideIdx >= slides.length - 1}
            onClick={() => setActiveSlideIdx((i) => Math.min(slides.length - 1, i + 1))}
            aria-label="Next slide"
            className="p-1.5 rounded bg-[#262626] hover:bg-[#323232] text-[#E5E5E5] disabled:opacity-35"
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-[#111111] space-y-4">
        <div className="mx-auto max-w-3xl min-h-[260px] bg-[#1C1C1C] border border-[#323232] rounded-[8px] p-6 sm:p-8 shadow-xl flex flex-col justify-center">
          <p className="text-[11px] uppercase tracking-wider text-[#8E8E8E] mb-2">
            Slide {slide.slideNumber}
          </p>
          <h3 className="text-[20px] font-bold text-white mb-4 break-words">{slide.title}</h3>
          {slide.paragraphs.length > 0 ? (
            <ul className="space-y-2 text-[14px] text-[#D4D4D4] list-disc pl-5">
              {slide.paragraphs.map((p, pIdx) => (
                <li key={pIdx} className="break-words">
                  {p}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-[#8E8E8E]">No additional body text on this slide.</p>
          )}
        </div>

        {slide.notes.length > 0 && (
          <div className="mx-auto max-w-3xl bg-[#181818] border border-[#2B2B2B] rounded-[6px] p-4">
            <p className="text-[11.5px] font-semibold text-[#A3A3A3] mb-1.5">Speaker notes</p>
            <div className="space-y-1 text-[13px] text-[#CCCCCC]">
              {slide.notes.map((n, nIdx) => (
                <p key={nIdx}>{n}</p>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
