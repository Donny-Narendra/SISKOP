import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info, X } from 'lucide-react';

export type InfoTooltipAlign = 'left' | 'center' | 'right';

export interface InfoTooltipProps {
  title: string;
  content: string;
  align?: InfoTooltipAlign;
  ariaLabel?: string;
  iconClassName?: string;
  testId?: string;
}

interface PopoverPosition {
  top: number;
  left: number;
}

const VIEWPORT_PADDING = 12;
const VERTICAL_GAP = 8;
const HOVER_CLOSE_DELAY_MS = 120;

export function computePopoverLeft(
  rect: Pick<DOMRect, 'left' | 'right' | 'width'>,
  popoverWidth: number,
  viewportWidth: number,
  align: InfoTooltipAlign = 'center'
): number {
  let desiredLeft: number;
  if (align === 'left') {
    desiredLeft = rect.left;
  } else if (align === 'right') {
    desiredLeft = rect.right - popoverWidth;
  } else {
    desiredLeft = rect.left + rect.width / 2 - popoverWidth / 2;
  }
  const maxLeft = Math.max(VIEWPORT_PADDING, viewportWidth - popoverWidth - VIEWPORT_PADDING);
  return Math.min(Math.max(VIEWPORT_PADDING, desiredLeft), maxLeft);
}

export default function InfoTooltip({
  title,
  content,
  align = 'center',
  ariaLabel,
  iconClassName = 'text-slate-500 hover:text-slate-700',
  testId,
}: InfoTooltipProps) {
  const [isHoverOpen, setIsHoverOpen] = useState(false);
  const [isClickPinned, setIsClickPinned] = useState(false);
  const [position, setPosition] = useState<PopoverPosition>({ top: 0, left: 0 });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOpen = isHoverOpen || isClickPinned;

  const clearHoverCloseTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const closeTooltip = useCallback(() => {
    clearHoverCloseTimer();
    setIsHoverOpen(false);
    setIsClickPinned(false);
  }, [clearHoverCloseTimer]);

  const updatePosition = useCallback(() => {
    if (typeof window === 'undefined' || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const fallbackWidth = Math.min(window.innerWidth >= 640 ? 320 : 288, window.innerWidth - VIEWPORT_PADDING * 2);
    const popoverWidth = popoverRef.current?.offsetWidth || fallbackWidth;
    const popoverHeight = popoverRef.current?.offsetHeight || 160;

    const left = computePopoverLeft(rect, popoverWidth, window.innerWidth, align);

    const belowTop = rect.bottom + VERTICAL_GAP;
    const aboveTop = rect.top - popoverHeight - VERTICAL_GAP;
    const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_PADDING;
    const spaceAbove = rect.top - VIEWPORT_PADDING;

    let top = belowTop;
    if (belowTop + popoverHeight > window.innerHeight - VIEWPORT_PADDING && spaceAbove > spaceBelow) {
      top = Math.max(VIEWPORT_PADDING, aboveTop);
    } else if (belowTop + popoverHeight > window.innerHeight - VIEWPORT_PADDING) {
      top = Math.max(VIEWPORT_PADDING, window.innerHeight - popoverHeight - VIEWPORT_PADDING);
    }

    setPosition({ top, left });
  }, [align]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePosition();
  }, [isOpen, title, content, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleScrollOrResize = () => {
      updatePosition();
    };

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      closeTooltip();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeTooltip();
      }
    };

    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, closeTooltip, updatePosition]);

  useEffect(() => {
    return () => {
      clearHoverCloseTimer();
    };
  }, [clearHoverCloseTimer]);

  const handleMouseEnter = () => {
    clearHoverCloseTimer();
    setIsHoverOpen(true);
  };

  const handleMouseLeave = () => {
    clearHoverCloseTimer();
    hoverCloseTimerRef.current = setTimeout(() => {
      setIsHoverOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const handleTriggerClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    clearHoverCloseTimer();
    setIsClickPinned((prev) => {
      const next = !prev;
      if (!next) {
        setIsHoverOpen(false);
      }
      return next;
    });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel ?? `Informasi: ${title}`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        data-testid={testId}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={handleTriggerClick}
        className={`no-print inline-flex items-center justify-center rounded-full p-0.5 transition-colors focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-slate-400 cursor-pointer ${iconClassName}`}
      >
        <Info className="w-3.5 h-3.5" aria-hidden="true" />
      </button>

      {isOpen && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={title}
            style={{ top: `${position.top}px`, left: `${position.left}px` }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onClick={(event) => event.stopPropagation()}
            className="fixed z-[9999] no-print w-72 sm:w-80 max-w-[calc(100vw-24px)] bg-slate-900 text-slate-50 border border-slate-700/80 rounded-xl shadow-2xl p-3.5 text-left normal-case tracking-normal font-normal"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs font-semibold text-white leading-snug">{title}</p>
              {isClickPinned && (
                <button
                  type="button"
                  onClick={closeTooltip}
                  aria-label="Tutup penjelasan"
                  className="inline-flex items-center justify-center rounded p-0.5 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            <p className="text-[11.5px] leading-relaxed text-slate-200 mt-1.5">{content}</p>
          </div>,
          document.body
        )}
    </>
  );
}
