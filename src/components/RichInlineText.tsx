import React from 'react';
import { useApp } from '../context/AppContext';
import { resolveMediaUrl } from '../utils/apiClient';
import { parseInlineLinks, resolveHrefToRoute } from '../utils/pageRegistry';
import type { AppRoute } from '../types';

export function isPdfOrUploadedAssetHref(rawHref: string | undefined | null): boolean {
  const trimmed = String(rawHref || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/uploads/')) return true;
  const pathPart = trimmed.split(/[?#]/)[0].toLowerCase();
  return pathPart.endsWith('.pdf');
}

function resolveAssetOpenHref(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (trimmed.startsWith('/uploads/')) {
    return resolveMediaUrl(trimmed);
  }
  return trimmed;
}

export function navigateWithHref(
  rawHref: string | undefined | null,
  navigate: (route: AppRoute) => void
): boolean {
  const resolved = resolveHrefToRoute(rawHref);
  if (resolved.type === 'invalid') return false;
  if (resolved.type === 'external') {
    window.open(resolved.href, '_blank', 'noopener,noreferrer');
    return true;
  }
  if (resolved.type === 'mailto') {
    window.location.href = resolved.href;
    return true;
  }
  if (resolved.type === 'hash') {
    const id = resolved.href.slice(1);
    const target = document.getElementById(id);
    if (target) target.scrollIntoView({ behavior: 'smooth' });
    return true;
  }
  if (isPdfOrUploadedAssetHref(resolved.href)) {
    window.open(resolveAssetOpenHref(resolved.href), '_blank', 'noopener,noreferrer');
    return true;
  }
  navigate(resolved.route);
  return true;
}

interface RichInlineTextProps {
  text: string | undefined | null;
  disableClicks?: boolean;
  linkClassName?: string;
}

export function RichInlineText({
  text,
  disableClicks = false,
  linkClassName,
}: RichInlineTextProps) {
  const { navigate } = useApp();
  const segments = parseInlineLinks(text);

  if (segments.length === 0) return null;

  const baseLinkCls =
    linkClassName ||
    'underline underline-offset-4 decoration-[1.5px] text-[#1D4ED8] dark:text-blue-400 hover:opacity-80 transition-opacity cursor-pointer pointer-events-auto relative z-[1] font-medium';

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type !== 'link' || !seg.href) {
          return <React.Fragment key={`${idx}_${seg.rawStart}`}>{seg.text}</React.Fragment>;
        }

        if (seg.kind === 'external' || isPdfOrUploadedAssetHref(seg.href)) {
          const openHref = resolveAssetOpenHref(seg.href);
          return (
            <a
              key={`${idx}_${seg.rawStart}`}
              href={openHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.stopPropagation();
                if (disableClicks) e.preventDefault();
              }}
              className={baseLinkCls}
            >
              {seg.text}
            </a>
          );
        }

        if (seg.kind === 'mailto') {
          return (
            <a
              key={`${idx}_${seg.rawStart}`}
              href={seg.href}
              onClick={(e) => {
                e.stopPropagation();
                if (disableClicks) e.preventDefault();
              }}
              className={baseLinkCls}
            >
              {seg.text}
            </a>
          );
        }

        if (seg.kind === 'hash') {
          return (
            <a
              key={`${idx}_${seg.rawStart}`}
              href={seg.href}
              onClick={(e) => {
                e.stopPropagation();
                if (disableClicks) {
                  e.preventDefault();
                  return;
                }
                const target = document.getElementById(seg.href!.slice(1));
                if (target) {
                  e.preventDefault();
                  target.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className={baseLinkCls}
            >
              {seg.text}
            </a>
          );
        }

        return (
          <a
            key={`${idx}_${seg.rawStart}`}
            href={seg.href}
            onClick={(e) => {
              e.stopPropagation();
              if (disableClicks) {
                e.preventDefault();
                return;
              }
              // Allow Ctrl/Cmd/Shift/Middle-click to open in new browser tab natively
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                return;
              }
              e.preventDefault();
              navigateWithHref(seg.href, navigate);
            }}
            className={baseLinkCls}
          >
            {seg.text}
          </a>
        );
      })}
    </>
  );
}
