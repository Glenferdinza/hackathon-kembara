'use client';

import React, { useState } from 'react';

interface PasswordInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  autoComplete?: string;
  className?: string;
  labelClassName?: string;
  showPassword?: boolean;
  onToggleShow?: () => void;
  hideToggle?: boolean;
}

/**
 * Input kata sandi terpadu dengan tombol Tampilkan/Sembunyikan yang memenuhi target sentuh mobile.
 */
export function PasswordInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  required = false,
  minLength,
  autoComplete,
  className = 'w-full min-h-[44px] sm:min-h-[38px] bg-white border border-slate-300 rounded-md px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:border-[#1E40AF] transition-colors',
  labelClassName = 'font-semibold text-slate-700',
  showPassword,
  onToggleShow,
  hideToggle = false,
}: PasswordInputProps) {
  const [internalShow, setInternalShow] = useState(false);
  const isVisible = showPassword !== undefined ? showPassword : internalShow;

  const handleToggle = () => {
    if (onToggleShow) {
      onToggleShow();
    } else {
      setInternalShow((prev) => !prev);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5 gap-2">
        <label htmlFor={id} className={labelClassName}>
          {label}
        </label>
        {!hideToggle && (
          <button
            type="button"
            onClick={handleToggle}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer py-0.5 shrink-0"
          >
            {isVisible ? 'Sembunyikan' : 'Tampilkan'}
          </button>
        )}
      </div>
      <input
        id={id}
        type={isVisible ? 'text' : 'password'}
        required={required}
        minLength={minLength}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={className}
      />
    </div>
  );
}
