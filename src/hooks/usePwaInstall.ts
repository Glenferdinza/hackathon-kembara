'use client';

import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface UsePwaInstallOptions {
  installedMessage?: string;
  acceptedMessage?: string;
  dismissedMessage?: string;
}

/**
 * Shared hook untuk menangkap event `beforeinstallprompt` dan status `display-mode: standalone`
 * pada halaman login dan distribusi PWA Admin / Operator.
 */
export function usePwaInstall(options?: UsePwaInstallOptions) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [feedback, setFeedback] = useState('');

  const installedMessage =
    options?.installedMessage || 'Aplikasi berhasil dipasang di layar utama perangkat Anda.';
  const acceptedMessage =
    options?.acceptedMessage || 'Pemasangan aplikasi diterima oleh browser.';
  const dismissedMessage = options?.dismissedMessage;

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const syncDisplayMode = () => {
      const iosStandalone =
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
      setIsStandalone(mediaQuery.matches || iosStandalone);
    };

    const timer = window.setTimeout(syncDisplayMode, 0);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
      setFeedback(installedMessage);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    mediaQuery.addEventListener('change', syncDisplayMode);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mediaQuery.removeEventListener('change', syncDisplayMode);
    };
  }, [installedMessage]);

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return;
    setInstalling(true);
    setFeedback('');
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setFeedback(acceptedMessage);
      } else if (dismissedMessage) {
        setFeedback(dismissedMessage);
      }
      setDeferredPrompt(null);
    } catch {
      setFeedback('Gunakan menu browser lalu pilih Tambah ke Layar Utama.');
    } finally {
      setInstalling(false);
    }
  }, [deferredPrompt, acceptedMessage, dismissedMessage]);

  return {
    deferredPrompt,
    isStandalone,
    installing,
    feedback,
    setFeedback,
    promptInstall,
  };
}
