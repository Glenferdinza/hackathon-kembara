'use client';

import React, { useEffect, useId, useRef } from 'react';

interface ModalDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  maxWidthClass?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
  closeOnBackdrop?: boolean;
  preventClose?: boolean;
  zIndexClass?: string;
}

/**
 * Kontainer modal terstandar Industrial ERP dengan `role="dialog"`, `aria-modal="true"`,
 * penutup tombol `Escape`, serta pemulihan fokus keyboard saat ditutup.
 */
export function ModalDialog({
  isOpen,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-lg',
  headerRight,
  children,
  closeOnBackdrop = true,
  preventClose = false,
  zIndexClass = 'z-50',
}: ModalDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const timer = window.setTimeout(() => {
      dialogRef.current?.focus();
    }, 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !preventClose) {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [isOpen, onClose, preventClose]);

  if (!isOpen) return null;

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/40 backdrop-blur-[2px]`}
      onClick={() => {
        if (closeOnBackdrop && !preventClose) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={`bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200/80 shadow-xl ${maxWidthClass} w-full max-h-[90vh] flex flex-col overflow-hidden focus:outline-none`}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || headerRight) && (
          <div className="px-5 pt-2.5 pb-3.5 sm:py-3.5 border-b border-slate-100 bg-white flex flex-col gap-2 shrink-0">
            <div className="w-9 h-1 rounded-full bg-slate-200 mx-auto sm:hidden" aria-hidden="true" />
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                {title && (
                  <h2 id={titleId} className="text-sm font-bold font-heading text-slate-900 truncate">
                    {title}
                  </h2>
                )}
                {subtitle && <p className="text-xs text-slate-600 mt-0.5">{subtitle}</p>}
              </div>
              {headerRight && <div className="shrink-0">{headerRight}</div>}
            </div>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
