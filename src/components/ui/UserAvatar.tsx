'use client';

import React, { useState } from 'react';

interface UserAvatarProps {
  src?: string | null;
  name: string;
  sizeClass?: string;
  textClass?: string;
  borderClass?: string;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function UserAvatar({
  src,
  name,
  sizeClass = 'w-8 h-8',
  textClass = 'text-[11px]',
  borderClass = 'border border-slate-200/90',
}: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;

  return (
    <div
      className={`${sizeClass} rounded-full bg-slate-100 text-slate-800 font-semibold ${textClass} flex items-center justify-center ${borderClass} overflow-hidden shrink-0`}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src!}
          alt={`Foto ${name}`}
          onError={() => setFailedSrc(src || null)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span>{getInitials(name)}</span>
      )}
    </div>
  );
}
