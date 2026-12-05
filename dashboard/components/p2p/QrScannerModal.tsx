'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { parsePaymentQrPayload, type ParsedPaymentQrPayload } from '@/lib/p2p/qr';
import { Camera, Upload, Link2, AlertCircle, CheckCircle2, VideoOff } from 'lucide-react';

interface QrScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDetected: (payload: ParsedPaymentQrPayload) => void;
}

type ScanTab = 'camera' | 'upload' | 'paste';

export function QrScannerModal({ isOpen, onClose, onDetected }: QrScannerModalProps) {
  const [activeTab, setActiveTab] = useState<ScanTab>('camera');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pasteValue, setPasteValue] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastScanTimeRef = useRef<number>(0);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const handleDecodedString = useCallback(
    (rawText: string): boolean => {
      const parsed = parsePaymentQrPayload(rawText);
      if (!parsed) return false;
      stopCamera();
      onDetected(parsed);
      onClose();
      return true;
    },
    [onClose, onDetected, stopCamera]
  );

  useEffect(() => {
    if (!isOpen || activeTab !== 'camera') {
      stopCamera();
      return;
    }

    let cancelled = false;

    async function startCamera() {
      setCameraError(null);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera access is unavailable in this browser context. Use Upload QR Image or Paste URI instead.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);

        const scanFrame = (timestamp: number) => {
          if (cancelled) return;
          if (timestamp - lastScanTimeRef.current >= 150) {
            lastScanTimeRef.current = timestamp;
            const video = videoRef.current;
            const canvas = canvasRef.current;
            if (video && canvas && video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) {
              const width = video.videoWidth;
              const height = video.videoHeight;
              if (width > 0 && height > 0) {
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(video, 0, 0, width, height);
                  const imageData = ctx.getImageData(0, 0, width, height);
                  const qrResult = jsQR(imageData.data, imageData.width, imageData.height, {
                    inversionAttempts: 'attemptBoth',
                  });
                  if (qrResult?.data) {
                    const matched = handleDecodedString(qrResult.data);
                    if (matched) return;
                    setCameraError(
                      'Scanned QR does not contain a supported EVM address, ENS domain, or EIP-681 payment URI.'
                    );
                  }
                }
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (!cancelled) {
          const msg =
            err instanceof Error ? err.message : 'Camera permission was denied or unavailable.';
          setCameraError(
            `${msg}. You can switch to "Upload QR Image" or "Paste URI".`
          );
        }
      }
    }

    startCamera();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [activeTab, handleDecodedString, isOpen, stopCamera]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setUploadError('Unable to inspect uploaded image canvas.');
        return;
      }
      ctx.drawImage(bitmap, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
        inversionAttempts: 'attemptBoth',
      });

      if (!decoded?.data) {
        setUploadError('No readable QR code found inside this image. Try a sharper crop.');
        return;
      }

      if (!handleDecodedString(decoded.data)) {
        setUploadError(
          `Decoded QR "${decoded.data.slice(0, 48)}" is not a valid address, ENS, or EIP-681 payment URI.`
        );
      }
    } catch {
      setUploadError('Could not decode image file. Upload a PNG, JPG, or WebP QR code.');
    } finally {
      e.target.value = '';
    }
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPasteError(null);
    if (!handleDecodedString(pasteValue)) {
      setPasteError('Enter a valid 0x address, ENS name, or ethereum: EIP-681 payment URI.');
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Scan Payment QR" maxWidth="max-w-lg">
      <div className="space-y-4">
        {/* Mode Switcher */}
        <div className="grid grid-cols-3 gap-2 p-1 rounded-xl bg-[#F8FAFC] dark:bg-white/5 border border-[#E2E8F0] dark:border-white/10">
          <button
            type="button"
            onClick={() => setActiveTab('camera')}
            className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-archivo font-medium transition-colors ${
              activeTab === 'camera'
                ? 'bg-white dark:bg-[#0D1E3F] text-[#1749F5] dark:text-[#5B8EFF] shadow-sm'
                : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#111111] dark:hover:text-white'
            }`}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Camera</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('upload')}
            className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-archivo font-medium transition-colors ${
              activeTab === 'upload'
                ? 'bg-white dark:bg-[#0D1E3F] text-[#1749F5] dark:text-[#5B8EFF] shadow-sm'
                : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#111111] dark:hover:text-white'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload Image</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('paste')}
            className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-archivo font-medium transition-colors ${
              activeTab === 'paste'
                ? 'bg-white dark:bg-[#0D1E3F] text-[#1749F5] dark:text-[#5B8EFF] shadow-sm'
                : 'text-[#64748B] dark:text-[#94A3B8] hover:text-[#111111] dark:hover:text-white'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Paste URI</span>
          </button>
        </div>

        {/* Camera Panel */}
        {activeTab === 'camera' && (
          <div className="space-y-3">
            <div className="relative aspect-square max-h-80 w-full mx-auto rounded-2xl overflow-hidden bg-black/90 border border-[#E2E8F0] dark:border-white/10 flex items-center justify-center">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`w-full h-full object-cover ${cameraActive ? 'opacity-100' : 'opacity-0'}`}
              />
              <canvas ref={canvasRef} className="hidden" />
              {cameraActive ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-48 h-48 rounded-2xl border-2 border-[#5B8EFF]/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]" />
                </div>
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-white/80 gap-2">
                  <VideoOff className="w-8 h-8 text-[#94A3B8]" />
                  <p className="text-xs font-archivo">
                    {cameraError ? 'Camera unavailable' : 'Starting camera...'}
                  </p>
                </div>
              )}
            </div>
            {cameraError && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 text-xs font-archivo text-amber-800 dark:text-amber-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{cameraError}</span>
              </div>
            )}
            <p className="text-[11px] text-center font-archivo text-[#64748B] dark:text-[#94A3B8]">
              Point your camera at any PaidX Receive QR or standard EIP-681 Ethereum USDC QR code.
            </p>
          </div>
        )}

        {/* Upload Image Panel */}
        {activeTab === 'upload' && (
          <div className="space-y-3">
            <label className="flex flex-col items-center justify-center gap-3 p-8 rounded-2xl border-2 border-dashed border-[#CBD5E1] dark:border-white/15 bg-[#F8FAFC] dark:bg-white/[0.02] hover:border-[#1749F5] cursor-pointer transition-colors text-center">
              <div className="w-12 h-12 rounded-2xl bg-[#ECEEFF] dark:bg-white/10 text-[#1749F5] dark:text-[#5B8EFF] flex items-center justify-center">
                <Upload className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-archivo font-semibold text-[#111111] dark:text-[#F5F8FF]">
                  Choose QR Image File
                </p>
                <p className="text-xs font-archivo text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                  Supports PNG, JPG, SVG, or WebP screenshots of a PaidX or EIP-681 QR
                </p>
              </div>
              <input
                type="file"
                accept="image/*"
                onChange={handleImageUpload}
                className="hidden"
              />
            </label>
            {uploadError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{uploadError}</span>
              </div>
            )}
          </div>
        )}

        {/* Paste URI Panel */}
        {activeTab === 'paste' && (
          <form onSubmit={handlePasteSubmit} className="space-y-3">
            <Input
              label="EIP-681 URI, ENS Domain, or 0x Address"
              placeholder="ethereum:0x1c7D...@11155111/transfer?address=0x...&uint256=5000000"
              value={pasteValue}
              onChange={(e) => setPasteValue(e.target.value)}
            />
            {pasteError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 text-xs font-archivo text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{pasteError}</span>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={!pasteValue.trim()}>
                <CheckCircle2 className="w-4 h-4 mr-1.5" />
                Apply Payload
              </Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
