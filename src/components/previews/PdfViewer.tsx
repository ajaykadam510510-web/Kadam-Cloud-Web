import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsRight,
  Download,
  FileText,
  Hand,
  Maximize2,
  Minus,
  MousePointer,
  PanelLeft,
  Plus,
  Printer,
  RotateCcw,
  RotateCw,
  X,
} from 'lucide-react';
import { formatBytes } from '../../lib/format';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfViewerProps {
  url: string;
  fileName: string;
  sizeBytes?: number;
  onDownload?: () => void;
  compact?: boolean;
}

type ZoomPreset =
  | 'auto'
  | 'actual'
  | 'page-fit'
  | 'page-width'
  | '0.5'
  | '0.75'
  | '1'
  | '1.2'
  | '1.5'
  | '2'
  | '3';

type ScrollMode = 'vertical' | 'horizontal' | 'wrapped';
type SpreadMode = 'none' | 'odd' | 'even';

interface PdfPageCanvasProps {
  doc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  zoomPreset: ZoomPreset;
  customScale: number | null;
  rotation: number;
  containerSize: { w: number; h: number };
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  isThumbnail?: boolean;
  isActiveThumb?: boolean;
  onSelectPage?: (p: number) => void;
  registerRef?: (pageNum: number, el: HTMLDivElement | null) => void;
}

function PdfPageCanvas({
  doc,
  pageNumber,
  zoomPreset,
  customScale,
  rotation,
  containerSize,
  scrollRootRef,
  isThumbnail = false,
  isActiveThumb = false,
  onSelectPage,
  registerRef,
}: PdfPageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const [inView, setInView] = useState(pageNumber <= 3);
  const [dimensions, setDimensions] = useState<{ w: number; h: number }>({
    w: isThumbnail ? 118 : 640,
    h: isThumbnail ? 160 : 880,
  });

  useEffect(() => {
    if (registerRef && !isThumbnail) {
      registerRef(pageNumber, wrapRef.current);
      return () => registerRef(pageNumber, null);
    }
  }, [pageNumber, registerRef, isThumbnail]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
          }
        }
      },
      {
        root: scrollRootRef.current,
        rootMargin: isThumbnail ? '240px' : '500px',
      }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [scrollRootRef, isThumbnail]);

  useEffect(() => {
    let active = true;
    if (!inView) return;

    const renderPage = async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (!active) return;

        const baseVp = page.getViewport({ scale: 1, rotation });
        let scale = 1;
        if (isThumbnail) {
          scale = 118 / Math.max(1, baseVp.width);
        } else if (customScale !== null) {
          scale = customScale;
        } else if (zoomPreset === 'actual' || zoomPreset === '1') {
          scale = 1;
        } else if (zoomPreset === 'page-width') {
          scale = Math.min(2.6, Math.max(0.35, containerSize.w / baseVp.width));
        } else if (zoomPreset === 'page-fit') {
          const sw = containerSize.w / baseVp.width;
          const sh = containerSize.h / baseVp.height;
          scale = Math.min(2.6, Math.max(0.3, Math.min(sw, sh)));
        } else if (zoomPreset === 'auto') {
          scale = Math.min(1.35, Math.max(0.45, containerSize.w / baseVp.width));
        } else {
          const numeric = Number.parseFloat(zoomPreset);
          scale = Number.isFinite(numeric) ? numeric : 1;
        }

        const viewport = page.getViewport({ scale, rotation });
        const dpr = Math.min(window.devicePixelRatio || 1, isThumbnail ? 1.5 : 2);
        const outputViewport = page.getViewport({ scale: scale * dpr, rotation });

        setDimensions({
          w: Math.max(40, Math.floor(viewport.width)),
          h: Math.max(40, Math.floor(viewport.height)),
        });

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }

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
        if (name !== 'RenderingCancelledException') {
          // keep canvas clean on interrupted render
        }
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
  }, [
    doc,
    pageNumber,
    zoomPreset,
    customScale,
    rotation,
    containerSize.w,
    containerSize.h,
    inView,
    isThumbnail,
  ]);

  if (isThumbnail) {
    return (
      <div
        ref={wrapRef}
        onClick={() => onSelectPage?.(pageNumber)}
        className={`flex flex-col items-center cursor-pointer py-2 px-2 rounded-[4px] transition-colors ${
          isActiveThumb ? 'bg-[#48484F]' : 'hover:bg-[#3A3A40]'
        }`}
      >
        <div
          className={`bg-white shadow-md overflow-hidden border-2 transition-colors ${
            isActiveThumb ? 'border-[#9CA3AF]' : 'border-transparent'
          }`}
          style={{ width: dimensions.w, height: dimensions.h }}
        >
          <canvas ref={canvasRef} className="block" />
        </div>
        <span className="mt-1 text-[11px] text-[#CCCCCC] tabular-nums">{pageNumber}</span>
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      data-pdf-page={pageNumber}
      className="bg-white shadow-[0_4px_20px_rgba(0,0,0,0.55)] shrink-0 overflow-hidden"
      style={{ width: dimensions.w, height: dimensions.h }}
    >
      <canvas ref={canvasRef} className="block" />
    </div>
  );
}

export function PdfViewer({
  url,
  fileName,
  sizeBytes,
  onDownload,
  compact = false,
}: PdfViewerProps) {
  const viewerRootRef = useRef<HTMLDivElement>(null);
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const thumbScrollRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);

  const [docInstance, setDocInstance] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  const [zoomPreset, setZoomPreset] = useState<ZoomPreset>('auto');
  const [customScale, setCustomScale] = useState<number | null>(null);
  const [rotation, setRotation] = useState(0);
  const [toolMode, setToolMode] = useState<'select' | 'hand'>('select');
  const [scrollMode, setScrollMode] = useState<ScrollMode>('vertical');
  const [spreadMode, setSpreadMode] = useState<SpreadMode>('none');

  const [presentationMode, setPresentationMode] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [docMeta, setDocMeta] = useState<Record<string, string>>({});
  const [printProgress, setPrintProgress] = useState<number | null>(null);
  const printAbortRef = useRef(false);

  const [loadingDoc, setLoadingDoc] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({
    w: 820,
    h: 640,
  });

  const panStateRef = useRef<{
    active: boolean;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);

  useEffect(() => {
    const el = scrollWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerSize({
          w: Math.max(240, entry.contentRect.width - 48),
          h: Math.max(240, entry.contentRect.height - 40),
        });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const onFs = () => {
      setPresentationMode(document.fullscreenElement === viewerRootRef.current);
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target as Node)) {
        setToolsOpen(false);
      }
    };
    if (toolsOpen) {
      document.addEventListener('mousedown', onDocDown);
      return () => document.removeEventListener('mousedown', onDocDown);
    }
  }, [toolsOpen]);

  useEffect(() => {
    let active = true;
    setLoadingDoc(true);
    setError(null);
    setDocInstance(null);
    setNumPages(0);
    setPageNumber(1);
    setPageInput('1');
    setRotation(0);
    setDocMeta({});

    const loadPdf = async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error('Unable to load PDF document.');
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
        setDocInstance(doc);
        setNumPages(doc.numPages);

        doc
          .getMetadata()
          .then((meta) => {
            if (!active || !meta?.info) return;
            const info = meta.info as Record<string, unknown>;
            const next: Record<string, string> = {};
            for (const key of ['Title', 'Author', 'Subject', 'Creator', 'Producer']) {
              if (typeof info[key] === 'string' && info[key].trim()) {
                next[key] = info[key].trim();
              }
            }
            setDocMeta(next);
          })
          .catch(() => {});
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
      printAbortRef.current = true;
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

  const registerPageRef = useCallback((pNum: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(pNum, el);
    else pageRefs.current.delete(pNum);
  }, []);

  const scrollToPage = useCallback(
    (next: number) => {
      if (numPages <= 0) return;
      const clamped = Math.min(numPages, Math.max(1, next));
      setPageNumber(clamped);
      const target = pageRefs.current.get(clamped);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'start' });
      }
    },
    [numPages]
  );

  const handleViewportScroll = () => {
    const container = scrollWrapRef.current;
    if (!container || numPages <= 1) return;
    const containerRect = container.getBoundingClientRect();
    const midY = containerRect.top + containerRect.height * 0.35;
    let bestPage = pageNumber;
    let bestDist = Infinity;

    for (const [pNum, el] of pageRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      const dist = Math.abs(rect.top - midY);
      if (rect.top <= midY && rect.bottom >= containerRect.top + 20) {
        bestPage = pNum;
        bestDist = 0;
        break;
      }
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = pNum;
      }
    }
    if (bestPage !== pageNumber) {
      setPageNumber(bestPage);
    }
  };

  const handleZoomStep = (delta: number) => {
    const cur =
      customScale !== null
        ? customScale
        : zoomPreset === 'auto' || zoomPreset === 'page-width' || zoomPreset === 'page-fit'
          ? 1.0
          : zoomPreset === 'actual'
            ? 1.0
            : Number.parseFloat(zoomPreset) || 1.0;
    const next = Math.min(3.0, Math.max(0.4, Number((cur + delta).toFixed(2))));
    setCustomScale(next);
  };

  const handleTogglePresentation = async () => {
    try {
      if (document.fullscreenElement === viewerRootRef.current) {
        await document.exitFullscreen();
      } else if (viewerRootRef.current) {
        setZoomPreset('page-fit');
        setCustomScale(null);
        await viewerRootRef.current.requestFullscreen();
      }
    } catch {
      // ignore fullscreen restrictions
    }
  };

  const handlePrint = async () => {
    const doc = pdfDocRef.current;
    if (!doc || printProgress !== null) return;
    printAbortRef.current = false;
    setPrintProgress(0);

    try {
      const pageImages: string[] = [];
      for (let i = 1; i <= doc.numPages; i += 1) {
        if (printAbortRef.current) {
          setPrintProgress(null);
          return;
        }
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 1.5, rotation });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
          pageImages.push(canvas.toDataURL('image/png'));
        }
        setPrintProgress(Math.round((i / doc.numPages) * 100));
      }

      if (printAbortRef.current) {
        setPrintProgress(null);
        return;
      }

      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);

      const frameDoc = iframe.contentDocument;
      if (frameDoc) {
        frameDoc.open();
        frameDoc.write('<!doctype html><html><head><style>@page{margin:0}body{margin:0;background:#fff}img{width:100%;display:block;page-break-after:always}</style></head><body></body></html>');
        frameDoc.close();
        for (const dataUrl of pageImages) {
          const img = frameDoc.createElement('img');
          img.src = dataUrl;
          frameDoc.body.appendChild(img);
        }
      }
      setPrintProgress(null);
      setTimeout(() => {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
        setTimeout(() => iframe.remove(), 3000);
      }, 150);
    } catch {
      setPrintProgress(null);
    }
  };

  const pagesArray = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages]
  );

  const groupedSpreads = useMemo(() => {
    if (spreadMode === 'none') {
      return pagesArray.map((p) => [p]);
    }
    const groups: number[][] = [];
    let idx = 0;
    if (spreadMode === 'even' && pagesArray.length > 0) {
      groups.push([pagesArray[0]]);
      idx = 1;
    }
    while (idx < pagesArray.length) {
      const pair = [pagesArray[idx]];
      if (idx + 1 < pagesArray.length) pair.push(pagesArray[idx + 1]);
      groups.push(pair);
      idx += 2;
    }
    return groups;
  }, [pagesArray, spreadMode]);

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

  const selectValue = customScale !== null ? String(customScale) : zoomPreset;

  return (
    <div
      ref={viewerRootRef}
      className={`w-full flex flex-col overflow-hidden relative ${
        compact
          ? 'h-[460px] max-w-5xl rounded-[6px] border border-[#2B2B2B]'
          : 'h-full'
      } ${presentationMode ? 'bg-black' : 'bg-[#2A2A2E]'}`}
    >
      {/* Top Charcoal PDF.js Style Toolbar */}
      {!presentationMode && (
        <div className="h-[40px] px-2.5 bg-[#38383D] border-b border-[#222225] flex items-center justify-between gap-2 text-[#EAEAEB] shrink-0 z-20">
          {/* Left: Sidebar Toggle, Prev/Next Page, Page Input */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loadingDoc}
              onClick={() => setSidebarOpen((v) => !v)}
              title="Toggle Sidebar"
              aria-label="Toggle PDF thumbnails sidebar"
              className={`p-1.5 rounded-[3px] transition-colors ${
                sidebarOpen ? 'bg-[#54545C] text-white' : 'hover:bg-[#4B4B52]'
              }`}
            >
              <PanelLeft size={16} />
            </button>

            <div className="w-px h-4 bg-[#525259] mx-0.5 hidden sm:block" />

            <button
              type="button"
              disabled={loadingDoc || pageNumber <= 1}
              onClick={() => scrollToPage(pageNumber - 1)}
              title="Previous Page"
              aria-label="Previous PDF page"
              className="p-1.5 rounded-[3px] hover:bg-[#4B4B52] disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              disabled={loadingDoc || pageNumber >= numPages}
              onClick={() => scrollToPage(pageNumber + 1)}
              title="Next Page"
              aria-label="Next PDF page"
              className="p-1.5 rounded-[3px] hover:bg-[#4B4B52] disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <ArrowDown size={14} />
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number.parseInt(pageInput, 10);
                if (Number.isFinite(parsed)) scrollToPage(parsed);
                else setPageInput(String(pageNumber));
              }}
              className="flex items-center gap-1.5 text-[12px] tabular-nums"
            >
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                aria-label="Current PDF page"
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => {
                  const parsed = Number.parseInt(pageInput, 10);
                  if (Number.isFinite(parsed)) scrollToPage(parsed);
                  else setPageInput(String(pageNumber));
                }}
                className="w-11 h-[24px] px-1.5 rounded-[3px] bg-[#222226] border border-[#4E4E54] text-white text-[12px] text-right outline-none focus:border-[#8E8E98]"
              />
              <span className="text-[#CCCCCC]">of {numPages || '—'}</span>
            </form>
          </div>

          {/* Center: Zoom Out, Zoom In, Zoom Mode Dropdown */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={loadingDoc}
              onClick={() => handleZoomStep(-0.15)}
              title="Zoom Out"
              aria-label="Zoom out PDF"
              className="p-1.5 rounded-[3px] hover:bg-[#4B4B52] disabled:opacity-35"
            >
              <Minus size={14} />
            </button>
            <div className="w-px h-4 bg-[#525259]" />
            <button
              type="button"
              disabled={loadingDoc}
              onClick={() => handleZoomStep(0.15)}
              title="Zoom In"
              aria-label="Zoom in PDF"
              className="p-1.5 rounded-[3px] hover:bg-[#4B4B52] disabled:opacity-35"
            >
              <Plus size={14} />
            </button>

            <select
              value={selectValue}
              aria-label="Zoom level"
              disabled={loadingDoc}
              onChange={(e) => {
                const val = e.target.value;
                if (['auto', 'actual', 'page-fit', 'page-width'].includes(val)) {
                  setZoomPreset(val as ZoomPreset);
                  setCustomScale(null);
                } else {
                  setZoomPreset(val as ZoomPreset);
                  setCustomScale(Number.parseFloat(val));
                }
              }}
              className="ml-1 h-[26px] px-2 rounded-[3px] bg-[#4A4A52] border border-[#5B5B63] text-[12px] text-white outline-none cursor-pointer"
            >
              <option value="auto">Automatic Zoom</option>
              <option value="actual">Actual Size</option>
              <option value="page-fit">Page Fit</option>
              <option value="page-width">Page Width</option>
              <option value="0.5">50%</option>
              <option value="0.75">75%</option>
              <option value="1">100%</option>
              <option value="1.2">120%</option>
              <option value="1.5">150%</option>
              <option value="2">200%</option>
              <option value="3">300%</option>
              {customScale !== null &&
                !['0.5', '0.75', '1', '1.2', '1.5', '2', '3'].includes(String(customScale)) && (
                  <option value={String(customScale)}>{Math.round(customScale * 100)}%</option>
                )}
            </select>
          </div>

          {/* Right: Presentation Mode, Print, More Tools */}
          <div className="flex items-center gap-1 relative" ref={toolsRef}>
            <button
              type="button"
              disabled={loadingDoc}
              onClick={() => void handleTogglePresentation()}
              title="Switch to Presentation Mode"
              aria-label="Presentation Mode"
              className="p-1.5 rounded-[3px] hover:bg-[#4B4B52] disabled:opacity-35"
            >
              <Maximize2 size={15} />
            </button>

            <button
              type="button"
              disabled={loadingDoc || printProgress !== null}
              onClick={() => void handlePrint()}
              title="Print"
              aria-label="Print PDF"
              className="p-1.5 rounded-[3px] hover:bg-[#4B4B52] disabled:opacity-35"
            >
              <Printer size={15} />
            </button>

            <button
              type="button"
              disabled={loadingDoc}
              onClick={() => setToolsOpen((v) => !v)}
              title="Tools"
              aria-label="PDF viewer tools"
              className={`p-1.5 rounded-[3px] transition-colors ${
                toolsOpen ? 'bg-[#54545C] text-white' : 'hover:bg-[#4B4B52]'
              }`}
            >
              <ChevronsRight size={16} />
            </button>

            {toolsOpen && (
              <div className="absolute right-0 top-9 w-[224px] bg-[#2D2D31] border border-[#45454B] rounded-[4px] shadow-2xl py-1.5 text-[12.5px] text-[#EAEAEB] z-40">
                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    scrollToPage(1);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249]"
                >
                  Go to First Page
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    scrollToPage(numPages);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249]"
                >
                  Go to Last Page
                </button>

                <div className="my-1.5 border-t border-[#404046]" />

                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    setRotation((r) => (r + 90) % 360);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249] flex items-center justify-between"
                >
                  <span>Rotate Clockwise</span>
                  <RotateCw size={13} className="text-[#B5B5BD]" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    setRotation((r) => (r + 270) % 360);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249] flex items-center justify-between"
                >
                  <span>Rotate Counterclockwise</span>
                  <RotateCcw size={13} className="text-[#B5B5BD]" />
                </button>

                <div className="my-1.5 border-t border-[#404046]" />

                <button
                  type="button"
                  onClick={() => {
                    setToolMode('select');
                    setToolsOpen(false);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249] flex items-center justify-between"
                >
                  <span className="inline-flex items-center gap-2">
                    <MousePointer size={13} />
                    <span>Text Selection Tool</span>
                  </span>
                  {toolMode === 'select' && <Check size={13} />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToolMode('hand');
                    setToolsOpen(false);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249] flex items-center justify-between"
                >
                  <span className="inline-flex items-center gap-2">
                    <Hand size={13} />
                    <span>Hand Tool</span>
                  </span>
                  {toolMode === 'hand' && <Check size={13} />}
                </button>

                <div className="my-1.5 border-t border-[#404046]" />

                {(
                  [
                    ['vertical', 'Vertical Scrolling'],
                    ['horizontal', 'Horizontal Scrolling'],
                    ['wrapped', 'Wrapped Scrolling'],
                  ] as const
                ).map(([modeKey, label]) => (
                  <button
                    key={modeKey}
                    type="button"
                    onClick={() => {
                      setScrollMode(modeKey);
                      setToolsOpen(false);
                    }}
                    className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249] flex items-center justify-between"
                  >
                    <span>{label}</span>
                    {scrollMode === modeKey && <Check size={13} />}
                  </button>
                ))}

                <div className="my-1.5 border-t border-[#404046]" />

                {(
                  [
                    ['none', 'No Spreads'],
                    ['odd', 'Odd Spreads'],
                    ['even', 'Even Spreads'],
                  ] as const
                ).map(([spreadKey, label]) => (
                  <button
                    key={spreadKey}
                    type="button"
                    onClick={() => {
                      setSpreadMode(spreadKey);
                      setToolsOpen(false);
                    }}
                    className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249] flex items-center justify-between"
                  >
                    <span>{label}</span>
                    {spreadMode === spreadKey && <Check size={13} />}
                  </button>
                ))}

                <div className="my-1.5 border-t border-[#404046]" />

                <button
                  type="button"
                  onClick={() => {
                    setToolsOpen(false);
                    setPropertiesOpen(true);
                  }}
                  className="w-full px-3.5 py-1.5 text-left hover:bg-[#424249]"
                >
                  Document Properties
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Body Split: Optional Left Thumbnails Sidebar + Scrollable Document Viewport */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {sidebarOpen && !presentationMode && docInstance && (
          <aside
            ref={thumbScrollRef}
            className="w-[168px] sm:w-[184px] bg-[#2D2D32] border-r border-[#222225] overflow-y-auto py-2 px-1.5 space-y-1 shrink-0"
          >
            {pagesArray.map((pNum) => (
              <PdfPageCanvas
                key={`thumb-${pNum}`}
                doc={docInstance}
                pageNumber={pNum}
                zoomPreset="auto"
                customScale={null}
                rotation={rotation}
                containerSize={containerSize}
                scrollRootRef={thumbScrollRef}
                isThumbnail
                isActiveThumb={pNum === pageNumber}
                onSelectPage={scrollToPage}
              />
            ))}
          </aside>
        )}

        <div
          ref={scrollWrapRef}
          onScroll={handleViewportScroll}
          onMouseDown={(e) => {
            if (toolMode !== 'hand' || !scrollWrapRef.current) return;
            panStateRef.current = {
              active: true,
              x: e.clientX,
              y: e.clientY,
              left: scrollWrapRef.current.scrollLeft,
              top: scrollWrapRef.current.scrollTop,
            };
          }}
          onMouseMove={(e) => {
            if (!panStateRef.current?.active || !scrollWrapRef.current) return;
            scrollWrapRef.current.scrollLeft =
              panStateRef.current.left - (e.clientX - panStateRef.current.x);
            scrollWrapRef.current.scrollTop =
              panStateRef.current.top - (e.clientY - panStateRef.current.y);
          }}
          onMouseUp={() => {
            if (panStateRef.current) panStateRef.current.active = false;
          }}
          onMouseLeave={() => {
            if (panStateRef.current) panStateRef.current.active = false;
          }}
          className={`flex-1 overflow-auto p-4 sm:p-6 ${
            presentationMode ? 'bg-black' : 'bg-[#2A2A2E]'
          } ${toolMode === 'hand' ? 'cursor-grab active:cursor-grabbing select-none' : ''}`}
        >
          {loadingDoc || !docInstance ? (
            <div className="h-full flex items-center justify-center">
              <div className="w-10 h-10 rounded-full border-[3px] border-white/25 border-t-white animate-spin" />
            </div>
          ) : (
            <div
              className={
                scrollMode === 'horizontal'
                  ? 'inline-flex flex-row items-start gap-4 min-h-full'
                  : scrollMode === 'wrapped'
                    ? 'flex flex-wrap justify-center items-start gap-4'
                    : 'flex flex-col items-center gap-4'
              }
            >
              {groupedSpreads.map((group, gIdx) => (
                <div
                  key={`spread-${gIdx}`}
                  className="flex flex-row items-start justify-center gap-3"
                >
                  {group.map((pNum) => (
                    <PdfPageCanvas
                      key={`page-${pNum}`}
                      doc={docInstance}
                      pageNumber={pNum}
                      zoomPreset={zoomPreset}
                      customScale={customScale}
                      rotation={rotation}
                      containerSize={containerSize}
                      scrollRootRef={scrollWrapRef}
                      registerRef={registerPageRef}
                    />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Preparing Document for Printing Progress Modal (Screenshot 14) */}
        {printProgress !== null && (
          <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
            <div className="w-[290px] bg-[#38383D] border border-[#525259] rounded-[6px] p-5 text-center shadow-2xl">
              <p className="text-[13px] font-medium text-white mb-3">
                Preparing document for printing
              </p>
              <div className="flex items-center gap-3 mb-4">
                <div className="flex-1 h-2 rounded-full bg-[#242428] overflow-hidden">
                  <div
                    className="h-full bg-[#38BDF8] transition-all duration-150"
                    style={{ width: `${printProgress}%` }}
                  />
                </div>
                <span className="text-[12px] text-[#E5E5E5] tabular-nums w-9 text-right">
                  {printProgress}%
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  printAbortRef.current = true;
                  setPrintProgress(null);
                }}
                className="h-[28px] px-4 rounded-[4px] bg-[#4A4A52] hover:bg-[#5A5A63] text-white text-[12px] font-medium"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Document Properties Dialog */}
        {propertiesOpen && (
          <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
            <div className="w-full max-w-[380px] bg-[#2D2D31] border border-[#45454B] rounded-[6px] p-5 shadow-2xl text-[13px] text-[#EAEAEB]">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-[14.5px] font-bold text-white">Document Properties</h3>
                <button
                  type="button"
                  onClick={() => setPropertiesOpen(false)}
                  aria-label="Close document properties"
                  className="p-1 text-[#A3A3A3] hover:text-white"
                >
                  <X size={16} />
                </button>
              </div>
              <dl className="space-y-2.5">
                <div className="flex justify-between gap-4">
                  <dt className="text-[#9E9EA8]">File name:</dt>
                  <dd className="text-right break-all">{fileName}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-[#9E9EA8]">File size:</dt>
                  <dd className="text-right tabular-nums">
                    {typeof sizeBytes === 'number' ? formatBytes(sizeBytes) : '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-[#9E9EA8]">Page count:</dt>
                  <dd className="text-right tabular-nums">{numPages}</dd>
                </div>
                {['Title', 'Author', 'Subject', 'Creator', 'Producer'].map((k) => (
                  <div key={k} className="flex justify-between gap-4">
                    <dt className="text-[#9E9EA8]">{k}:</dt>
                    <dd className="text-right break-all">{docMeta[k] || '—'}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setPropertiesOpen(false)}
                  className="h-[32px] px-4 rounded-[4px] bg-[#4A4A52] hover:bg-[#5A5A63] text-white text-[12.5px] font-medium"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
