import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, WrapText } from 'lucide-react';
import { copyTextToClipboard } from '../../lib/clipboard';
import {
  CodeTokenKind,
  detectCodeLanguage,
  formatLanguageDisplayName,
  getFileExtension,
  parseCsvRows,
  sanitizePreviewText,
  tokenizeCodeLine,
} from '../../lib/textCodePreview';

const MAX_PREVIEW_CHARS = 300_000;

const TOKEN_CLASSES: Record<CodeTokenKind, string> = {
  plain: 'text-[#E5E5E5]',
  keyword: 'text-[#F472B6] font-medium',
  type: 'text-[#60A5FA]',
  string: 'text-[#86EFAC]',
  number: 'text-[#FBBF24]',
  comment: 'text-[#737373] italic',
  operator: 'text-[#9CA3AF]',
  tag: 'text-[#60A5FA]',
  attr: 'text-[#FBBF24]',
  key: 'text-[#93C5FD]',
};

export function CodePreview({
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
  const [rawText, setRawText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState(false);
  const [prettyJson, setPrettyJson] = useState(true);
  const [csvTableMode, setCsvTableMode] = useState(true);
  const [copied, setCopied] = useState(false);

  const lang = useMemo(() => detectCodeLanguage(fileName, mimeType), [fileName, mimeType]);
  const langLabel = useMemo(
    () => formatLanguageDisplayName(lang, fileName),
    [lang, fileName]
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setRawText(null);
    setTruncated(false);

    fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load file contents.');
        const txt = await res.text();
        if (!active) return;
        const cleaned = sanitizePreviewText(txt);
        if (cleaned.length > MAX_PREVIEW_CHARS) {
          setRawText(cleaned.slice(0, MAX_PREVIEW_CHARS));
          setTruncated(true);
        } else {
          setRawText(cleaned);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to preview text file.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [url]);

  const displayedText = useMemo(() => {
    if (rawText === null) return '';
    if (lang === 'json' && prettyJson) {
      try {
        return JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        return rawText;
      }
    }
    return rawText;
  }, [rawText, lang, prettyJson]);

  const lines = useMemo(() => displayedText.split(/\r?\n/), [displayedText]);

  const csvRows = useMemo(() => {
    if (lang !== 'csv' || !csvTableMode || rawText === null) return null;
    const delimiter = getFileExtension(fileName) === 'tsv' ? '\t' : ',';
    return parseCsvRows(rawText, delimiter);
  }, [lang, csvTableMode, rawText, fileName]);

  const handleCopy = async () => {
    if (!displayedText) return;
    const ok = await copyTextToClipboard(displayedText);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  if (loading) {
    return <p className="text-[13.5px] text-[#A3A3A3]">Loading document...</p>;
  }

  if (error || rawText === null) {
    return (
      <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-6 text-center max-w-sm">
        <p className="text-[14px] font-semibold text-white mb-1 break-all">{fileName}</p>
        <p className="text-[13px] text-[#FCA5A5] mb-4">{error || 'Unable to load text preview.'}</p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="h-[34px] px-4 rounded-[4px] bg-white text-[#141414] text-[13px] font-semibold inline-flex items-center gap-2"
          >
            <Download size={14} />
            <span>Download</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`w-full max-w-5xl bg-[#161616] border border-[#2C2C2C] rounded-[6px] flex flex-col overflow-hidden select-text ${
        compact ? 'h-[420px]' : 'h-full'
      }`}
    >
      {/* Code Header Bar */}
      <div className="px-3.5 py-2 bg-[#1D1D1D] border-b border-[#2C2C2C] flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2.5 text-[12px]">
          <span className="px-2 py-0.5 rounded bg-[#282828] text-[#E5E5E5] font-medium">
            {langLabel}
          </span>
          <span className="text-[#8E8E8E] tabular-nums">
            {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </span>
          {truncated && (
            <span className="text-[#FBBF24]">Truncated preview — download for full file</span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {lang === 'json' && (
            <button
              type="button"
              onClick={() => setPrettyJson((v) => !v)}
              className="h-[28px] px-2.5 rounded bg-[#262626] hover:bg-[#333333] text-[#E5E5E5] text-[12px] font-medium"
            >
              {prettyJson ? 'Raw' : 'Format JSON'}
            </button>
          )}
          {lang === 'csv' && (
            <button
              type="button"
              onClick={() => setCsvTableMode((v) => !v)}
              className="h-[28px] px-2.5 rounded bg-[#262626] hover:bg-[#333333] text-[#E5E5E5] text-[12px] font-medium"
            >
              {csvTableMode ? 'Source' : 'Table'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setWordWrap((w) => !w)}
            title="Toggle word wrap"
            className={`h-[28px] px-2.5 rounded text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              wordWrap
                ? 'bg-[#363636] text-white'
                : 'bg-[#262626] hover:bg-[#333333] text-[#D4D4D4]'
            }`}
          >
            <WrapText size={13} />
            <span className="hidden sm:inline">Wrap</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="h-[28px] px-2.5 rounded bg-[#262626] hover:bg-[#333333] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
          >
            {copied ? <Check size={13} className="text-[#22C55E]" /> : <Copy size={13} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {/* Content Viewport */}
      {csvRows ? (
        <div className="flex-1 overflow-auto bg-[#141414]">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <tbody>
              {csvRows.map((row, rIdx) => (
                <tr
                  key={rIdx}
                  className={
                    rIdx === 0
                      ? 'bg-[#1F1F1F] font-semibold text-white border-b border-[#323232]'
                      : 'border-b border-[#222222] hover:bg-[#1B1B1B] text-[#E5E5E5]'
                  }
                >
                  <td className="px-2.5 py-1.5 text-[11px] text-[#666666] border-r border-[#242424] tabular-nums select-none w-10 text-right">
                    {rIdx + 1}
                  </td>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="px-3 py-1.5 border-r border-[#222222] max-w-[320px] truncate"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex-1 overflow-auto bg-[#121212] font-mono text-[12.5px] leading-[1.6]">
          <div className="min-w-full py-3">
            {lines.map((line, idx) => {
              const tokens = tokenizeCodeLine(line, lang);
              return (
                <div key={idx} className="flex px-3 hover:bg-[#1A1A1A]">
                  <span className="w-11 pr-3 text-right text-[#5C5C5C] select-none shrink-0 tabular-nums">
                    {idx + 1}
                  </span>
                  <span
                    className={`flex-1 min-w-0 ${
                      wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                    }`}
                  >
                    {tokens.map((tok, tIdx) => (
                      <span key={tIdx} className={TOKEN_CLASSES[tok.kind]}>
                        {tok.text}
                      </span>
                    ))}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
