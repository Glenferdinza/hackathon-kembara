'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface ResponsiveSelectOption {
  value: string;
  label: string;
  subLabel?: string;
  searchText?: string;
}

interface ResponsiveSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: ResponsiveSelectOption[];
  placeholder?: string;
  emptyText?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}

/**
 * Custom dropdown terkunci ke lebar parent (`left-0 right-0 w-full`) agar popup
 * native `<select>` OS tidak meluber keluar viewport mobile saat opsi panjang.
 * Mendukung navigasi keyboard (ArrowUp/ArrowDown/Home/End/Enter/Escape),
 * posisi buka adaptif (atas/bawah), serta target sentuh minimal 44px di mobile.
 */
export function ResponsiveSelect({
  value,
  onChange,
  options,
  placeholder = 'Pilih opsi...',
  emptyText = 'Tidak ada pilihan tersedia.',
  searchable = false,
  searchPlaceholder = 'Cari...',
  disabled = false,
  ariaLabel,
}: ResponsiveSelectProps) {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const listboxId = useId();

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.subLabel || ''} ${opt.searchText || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  const safeHighlightedIndex =
    filteredOptions.length === 0
      ? -1
      : highlightedIndex >= 0 && highlightedIndex < filteredOptions.length
        ? highlightedIndex
        : 0;

  useEffect(() => {
    if (!open) return;

    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);

    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, [open]);

  useEffect(() => {
    if (open && searchable) {
      const timer = window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 10);
      return () => window.clearTimeout(timer);
    }
  }, [open, searchable]);

  useEffect(() => {
    if (!open || safeHighlightedIndex < 0) return;
    optionRefs.current[safeHighlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, safeHighlightedIndex]);

  const computeOpenDirection = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return false;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    return spaceBelow < 260 && spaceAbove > spaceBelow;
  };

  const openDropdown = () => {
    if (disabled) return;
    setQuery('');
    setOpenUpward(computeOpenDirection());
    const idx = options.findIndex((opt) => opt.value === value);
    setHighlightedIndex(idx >= 0 ? idx : options.length > 0 ? 0 : -1);
    setOpen(true);
  };

  const closeDropdown = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  };

  const handleToggle = () => {
    if (disabled) return;
    if (open) {
      closeDropdown(false);
    } else {
      openDropdown();
    }
  };

  const selectOption = (optValue: string) => {
    onChange(optValue);
    closeDropdown(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;

    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDropdown();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      closeDropdown(true);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightedIndex((safeHighlightedIndex + 1) % filteredOptions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setHighlightedIndex(
          (safeHighlightedIndex - 1 + filteredOptions.length) % filteredOptions.length
        );
      }
      return;
    }

    const isSearchFocused = document.activeElement === searchInputRef.current;

    if (e.key === 'Home' && !isSearchFocused) {
      e.preventDefault();
      if (filteredOptions.length > 0) setHighlightedIndex(0);
      return;
    }

    if (e.key === 'End' && !isSearchFocused) {
      e.preventDefault();
      if (filteredOptions.length > 0) setHighlightedIndex(filteredOptions.length - 1);
      return;
    }

    if (e.key === 'Enter') {
      if (safeHighlightedIndex >= 0 && safeHighlightedIndex < filteredOptions.length) {
        e.preventDefault();
        selectOption(filteredOptions[safeHighlightedIndex].value);
      }
    }
  };

  const activeDescendantId =
    open && safeHighlightedIndex >= 0 ? `${listboxId}-opt-${safeHighlightedIndex}` : undefined;

  return (
    <div ref={containerRef} onKeyDown={handleKeyDown} className="relative w-full min-w-0">
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeDescendantId}
        onClick={handleToggle}
        className={`w-full min-w-0 min-h-[42px] sm:min-h-0 px-3.5 py-2 bg-white border rounded-xl text-left flex items-center justify-between gap-2 text-[13px] sm:text-xs font-semibold transition-colors cursor-pointer disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed ${
          open ? 'border-[#1E40AF]' : 'border-slate-200/90 hover:border-slate-300'
        }`}
      >
        <span
          className={`min-w-0 flex-1 truncate ${
            selectedOption ? 'text-slate-900' : 'text-slate-500 font-normal'
          }`}
        >
          {selectedOption
            ? selectedOption.subLabel
              ? `${selectedOption.label} (${selectedOption.subLabel})`
              : selectedOption.label
            : placeholder}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-500 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-[#1E40AF]' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          className={`absolute z-40 left-0 right-0 w-full bg-white border border-slate-200 rounded-2xl shadow-lg overflow-hidden ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          {searchable && (
            <div className="p-2 border-b border-slate-100 bg-white">
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setHighlightedIndex(0);
                }}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="w-full min-h-[40px] sm:min-h-0 px-3.5 py-2 sm:py-1.5 text-[13px] sm:text-xs bg-[#F4F6FA] border border-slate-200/80 rounded-full text-slate-900 placeholder:text-slate-500 focus:outline-none focus:bg-white focus:border-[#1E40AF]"
              />
            </div>
          )}

          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-3 text-xs text-slate-600 text-center">{emptyText}</div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === safeHighlightedIndex;
                return (
                  <button
                    key={opt.value}
                    id={`${listboxId}-opt-${idx}`}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => selectOption(opt.value)}
                    className={`w-full min-h-[44px] px-3 py-2.5 sm:py-2 text-left flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-slate-100 text-[#1E40AF]'
                        : isHighlighted
                          ? 'bg-slate-50 text-slate-900'
                          : 'bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] sm:text-xs font-semibold leading-snug break-words">
                        {opt.label}
                      </div>
                      {opt.subLabel && (
                        <div className="text-xs text-slate-600 tabular-nums mt-0.5 leading-snug break-words">
                          {opt.subLabel}
                        </div>
                      )}
                    </div>
                    {isSelected && (
                      <Check className="w-4 h-4 text-[#1E40AF] shrink-0 mt-0.5" aria-hidden="true" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
