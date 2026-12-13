import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerProps {
  url: string;
  fileName: string;
  onDownload?: () => void;
  compact?: boolean;
}

export function PdfViewer({ url, fileName, onDownload, compact = false }: PdfViewerProps) {
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  const [numPages, setNumPages] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [fitMode, setFitMode] = useState<'fit-width' | 'fit-page' | 'manual'>('fit-width');
  const [manualScale, setManualScale] = useState(1.2);
  const [effectiveScalePct, setEffectiveScalePct] = useState(100);
  const [loadingDoc, setLoadingDoc] = useState(true);
  const [renderingPage, setRenderingPage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({ w: 800, h: 600 });

  useEffect(() => {
    const el = scrollWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerSize({
          w: Math.max(240, entry.contentRect.width - 32),
          h: Math.max(240, entry.contentRect.height - 32),
        });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingDoc(true);
    setError(null);
    setNumPages(0);
    setPageNumber(1);
    setPageInput('1');

    const loadPdf = async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error('Unable to load PDF document.');
        }
        const buffer = await res.arrayBuffer();
        const loadingTask = pdfjsLib.getDocument({ data: buffer });
        loadingTaskRef.current = loadingTask;
        const doc = await loadingTask.promise;
        if (!active) {
          await doc.cleanup().catch(() => {});
          await loadingTask.destroy().catch(() => {});
          return;
        }
        if (pdfDocRef.current) {
          await pdfDocRef.current.cleanup().catch(() => {});
        }
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : 'Unable to preview PDF document.';
        setError(
          /password/i.test(msg)
            ? 'This PDF is password-protected. Download it to open locally.'
            : 'Unable to render this PDF inline. Download the file to view it.'
        );
      } finally {
        if (active) setLoadingDoc(false);
      }
    };

    void loadPdf();

    return () => {
      active = false;
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // ignore
      }
      if (pdfDocRef.current) {
        void pdfDocRef.current.cleanup().catch(() => {});
        pdfDocRef.current = null;
      }
      if (loadingTaskRef.current) {
        void loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
    };
  }, [url]);

  useEffect(() => {
    setPageInput(String(pageNumber));
  }, [pageNumber]);

  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages === 0) return;

    let active = true;
    setRenderingPage(true);

    const renderPage = async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }

        const page = await doc.getPage(pageNumber);
        if (!active) return;

        const baseViewport = page.getViewport({ scale: 1 });
        let scale = manualScale;
        if (fitMode === 'fit-width') {
          scale = Math.min(2.5, Math.max(0.4, containerSize.w / baseViewport.width));
        } else if (fitMode === 'fit-page') {
          const scaleW = containerSize.w / baseViewport.width;
          const scaleH = containerSize.h / baseViewport.height;
          scale = Math.min(2.5, Math.max(0.35, Math.min(scaleW, scaleH)));
        }
        setEffectiveScalePct(Math.round(scale * 100));

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale });
        const outputViewport = page.getViewport({ scale: scale * dpr });

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(outputViewport.width);
        canvas.height = Math.floor(outputViewport.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const task = page.render({
          canvasContext: ctx,
          viewport: outputViewport,
          canvas,
        });
        renderTaskRef.current = task;
        await task.promise;
      } catch (err: unknown) {
        const name = (err as { name?: string })?.name;
        if (name !== 'RenderingCancelledException' && active) {
          setError('Unable to render this PDF page.');
        }
      } finally {
        if (active) setRenderingPage(false);
      }
    };

    void renderPage();

    return () => {
      active = false;
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // ignore
      }
    };
  }, [numPages, pageNumber, fitMode, manualScale, containerSize]);

  const goToPage = (next: number) => {
    if (numPages <= 0) return;
    setPageNumber(Math.min(numPages, Math.max(1, next)));
  };

  const handleZoomOut = () => {
    const base = effectiveScalePct / 100;
    setFitMode('manual');
    setManualScale(Math.max(0.4, Number((base - 0.2).toFixed(2))));
  };

  const handleZoomIn = () => {
    const base = effectiveScalePct / 100;
    setFitMode('manual');
    setManualScale(Math.min(3.0, Number((base + 0.2).toFixed(2))));
  };

  if (error) {
    return (
      <div className="bg-[#1E1E1E] border border-[#2D2D2D] rounded-[8px] p-8 text-center max-w-sm">
        <div className="flex justify-center mb-3">
          <FileText size={40} className="text-[#DC2626]" />
        </div>
        <p className="text-[14px] font-semibold text-white mb-1 break-all">{fileName}</p>
        <p className="text-[13px] text-[#9A9A9A] mb-5">{error}</p>
        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="h-[36px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2"
          >
            <Download size={15} />
            <span>Download PDF</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`w-full max-w-5xl bg-[#141414] border border-[#2B2B2B] rounded-[6px] flex flex-col overflow-hidden ${
        compact ? 'h-[420px]' : 'h-full'
      }`}
    >
      {/* PDF Controls Toolbar */}
      <div className="px-3 py-2 bg-[#1A1A1A] border-b border-[#2B2B2B] flex items-center justify-between gap-2 flex-wrap shrink-0">
        {/* Page Navigation */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loadingDoc || pageNumber <= 1}
            onClick={() => goToPage(pageNumber - 1)}
            aria-label="Previous PDF page"
            className="p-1.5 rounded bg-[#242424] hover:bg-[#323232] text-[#E5E5E5] disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <ChevronLeft size={15} />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number.parseInt(pageInput, 10);
              if (Number.isFinite(parsed)) goToPage(parsed);
              else setPageInput(String(pageNumber));
            }}
            className="flex items-center gap-1.5 text-[12.5px] text-[#D4D4D4] tabular-nums"
          >
            <span className="hidden sm:inline">Page</span>
            <input
              type="text"
              inputMode="numeric"
              value={pageInput}
              aria-label="Current PDF page"
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const parsed = Number.parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) goToPage(parsed);
                else setPageInput(String(pageNumber));
              }}
              className="w-11 h-[26px] px-1.5 text-center rounded bg-[#141414] border border-[#383838] text-white text-[12px] outline-none focus:border-white"
            />
            <span className="text-[#8E8E8E]">of {numPages || '—'}</span>
          </form>
          <button
            type="button"
            disabled={loadingDoc || pageNumber >= numPages}
            onClick={() => goToPage(pageNumber + 1)}
            aria-label="Next PDF page"
            className="p-1.5 rounded bg-[#242424] hover:bg-[#323232] text-[#E5E5E5] disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <ChevronRight size={15} />
          </button>
        </div>

        {/* Zoom & Fit Controls */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={loadingDoc}
            onClick={handleZoomOut}
            title="Zoom out"
            aria-label="Zoom out PDF"
            className="p-1.5 rounded bg-[#242424] hover:bg-[#323232] text-[#E5E5E5] disabled:opacity-35"
          >
            <ZoomOut size={15} />
          </button>
          <span className="w-12 text-center text-[12px] text-[#D4D4D4] tabular-nums">
            {effectiveScalePct}%
          </span>
          <button
            type="button"
            disabled={loadingDoc}
            onClick={handleZoomIn}
            title="Zoom in"
            aria-label="Zoom in PDF"
            className="p-1.5 rounded bg-[#242424] hover:bg-[#323232] text-[#E5E5E5] disabled:opacity-35"
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            disabled={loadingDoc}
            onClick={() =>
              setFitMode((m) => (m === 'fit-page' ? 'fit-width' : 'fit-page'))
            }
            title={fitMode === 'fit-page' ? 'Fit to width' : 'Fit to screen'}
            className={`h-[28px] px-2.5 rounded text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors ${
              fitMode !== 'manual'
                ? 'bg-[#343434] text-white'
                : 'bg-[#242424] hover:bg-[#323232] text-[#D4D4D4]'
            }`}
          >
            <Maximize2 size={13} />
            <span>{fitMode === 'fit-page' ? 'Fit page' : 'Fit width'}</span>
          </button>
        </div>
      </div>

      {/* Rendered PDF Canvas Area */}
      <div
        ref={scrollWrapRef}
        className="flex-1 overflow-auto bg-[#0D0D0D] p-4 flex justify-center items-start relative select-text"
      >
        {loadingDoc ? (
          <div className="my-auto text-[13.5px] text-[#A3A3A3]">Loading PDF document...</div>
        ) : (
          <div className="relative shadow-2xl bg-white rounded-[2px] overflow-hidden">
            <canvas ref={canvasRef} className="block" />
            {renderingPage && (
              <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 text-[11px] text-white">
                Rendering...
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
