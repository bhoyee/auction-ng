'use client';
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Check, Copy, Share2, Smartphone } from 'lucide-react';

/**
 * Getting the Pickup app onto a phone (2026-11-29): staff scan the QR code
 * with the phone camera, or copy or share the link. The desk is phone-only:
 * it scans buyer passes with the camera and is added to the home screen.
 */
export function PickupAppLink() {
  const [address, setAddress] = useState('');
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    setAddress(new URL('/pickup/desk', window.location.origin).href);
    setCanShare(typeof navigator.share === 'function');
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // The QR code as SVG squares, so it follows the theme and stays sharp.
  const qr = useMemo(() => {
    if (!address) return null;
    const code = qrcode(0, 'M');
    code.addData(address);
    code.make();
    const size = code.getModuleCount();
    let path = '';
    for (let row = 0; row < size; row++)
      for (let col = 0; col < size; col++)
        if (code.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
    return { size, path };
  }, [address]);
  return (
    <aside className="lv-pickup-app-entry" aria-label="Pickup app for phones">
      <div className="lv-pickup-app-qr">
        {qr ? (
          <svg
            viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}
            role="img"
            aria-label="QR code that opens the Pickup app"
          >
            <rect
              x="-2"
              y="-2"
              width={qr.size + 4}
              height={qr.size + 4}
              fill="#fff"
            />
            <path d={qr.path} fill="currentColor" />
          </svg>
        ) : (
          <Smartphone size={28} aria-hidden="true" />
        )}
      </div>
      <div className="lv-pickup-app-copy">
        <h2>Pickup app for phones</h2>
        <p>
          Scan the code with the phone camera, then add it to the home screen.
          Staff scan buyer passes with the phone.
        </p>
        <a
          className="lv-pickup-app-address"
          href="/pickup/desk"
          target="_blank"
          rel="noopener noreferrer"
        >
          {address || '/pickup/desk'}
        </a>
        <div className="lv-pickup-app-actions">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(address)
                .then(() => setCopied(true))
                .catch(() => {});
            }}
            aria-live="polite"
          >
            {copied ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Copy size={16} aria-hidden="true" />
            )}
            {copied ? 'Copied' : 'Copy link'}
          </button>
          {canShare && (
            <button
              type="button"
              onClick={() => {
                void navigator
                  .share({
                    title: 'GiddyDeal Pickup',
                    text: 'Open the GiddyDeal Pickup desk on your phone',
                    url: address,
                  })
                  .catch(() => {});
              }}
            >
              <Share2 size={16} aria-hidden="true" />
              Share
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
