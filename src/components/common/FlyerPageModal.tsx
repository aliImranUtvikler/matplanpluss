'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ExternalLink,
  CheckCircle2,
  Tag,
  ShieldCheck,
  Calendar,
  AlertCircle,
  Maximize2
} from 'lucide-react';
import type { NormalizedOffer, StoreChain } from '../../types/contracts';

interface FlyerPageModalProps {
  offer: NormalizedOffer | null;
  onClose: () => void;
}

const CHAIN_STYLES: Record<StoreChain, { label: string; badgeClass: string; hex: string }> = {
  REMA_1000: {
    label: 'REMA 1000',
    badgeClass: 'bg-[#EDF2F7] text-[#2B4C6F] border-[#CBD8E6]',
    hex: '#2B4C6F'
  },
  KIWI: {
    label: 'KIWI',
    badgeClass: 'bg-[#EAF2EC] text-[#2F523A] border-[#C9DEC9]',
    hex: '#2F523A'
  },
  MENY: {
    label: 'MENY',
    badgeClass: 'bg-[#F9EDF0] text-[#7D3547] border-[#E7C6CE]',
    hex: '#7D3547'
  },
  COOP_EXTRA: {
    label: 'Coop Extra',
    badgeClass: 'bg-[#FBF0EC] text-[#8F3F29] border-[#ECCBC0]',
    hex: '#8F3F29'
  },
  SPAR: {
    label: 'SPAR',
    badgeClass: 'bg-[#FBEFEE] text-[#8A3333] border-[#E8C5C5]',
    hex: '#8A3333'
  },
  JOKER: {
    label: 'Joker',
    badgeClass: 'bg-[#EAF4F6] text-[#295A66] border-[#C5DFE5]',
    hex: '#295A66'
  },
  ODA: {
    label: 'Oda',
    badgeClass: 'bg-[#FAF3E6] text-[#7A5622] border-[#E8D6B5]',
    hex: '#7A5622'
  }
};

/**
 * Robust kandidat-resolusjon for kundeavis-bilder
 * Støtter både localhost:3000, subpaths som /matplanpluss på GitHub Pages, samt relative filbaner
 */
function getFlyerImageCandidates(rawUrl: string | undefined): string[] {
  if (!rawUrl) return [];
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return [rawUrl];
  }

  const clean = rawUrl.replace(/^\.?\/+/, '');
  const basePath = (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_BASE_PATH) || '';
  const isGhPages =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/matplanpluss');

  const list: string[] = [];

  // 1. BasePath fra environment (f.eks. /matplanpluss)
  if (basePath) {
    const cleanBase = basePath.replace(/\/+$/, '');
    list.push(`${cleanBase}/${clean}`);
  }

  // 2. Window pathname sjekk for GitHub Pages
  if (isGhPages && !basePath) {
    list.push(`/matplanpluss/${clean}`);
  }

  // 3. Relativ sti (fungerer uansett subpath når appen serverer fra public/)
  list.push(`./${clean}`);
  list.push(clean);

  // 4. Absolutt sti (fungerer lokalt på localhost og under rot-domener)
  list.push(`/${clean}`);

  return Array.from(new Set(list));
}

export default function FlyerPageModal({ offer, onClose }: FlyerPageModalProps) {
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [imgLoading, setImgLoading] = useState<boolean>(true);
  const [imgError, setImgError] = useState<boolean>(false);

  // Kandidat-URL-er for feilfri lasting på tvers av miljøer
  const rawImageUrl = offer?.flyerImageUrl || offer?.imageUrl;
  const candidateUrls = useMemo(() => getFlyerImageCandidates(rawImageUrl), [rawImageUrl]);
  const [candidateIndex, setCandidateIndex] = useState<number>(0);

  // Nullstill ved endring av tilbud
  useEffect(() => {
    if (offer) {
      setZoomLevel(1);
      setCandidateIndex(0);
      setImgLoading(true);
      setImgError(false);
    }
  }, [offer?.id]);

  // Lukk med Escape-tasten
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    },
    [onClose]
  );

  useEffect(() => {
    if (offer) {
      window.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [offer, handleKeyDown]);

  if (!offer) return null;

  const chainInfo = CHAIN_STYLES[offer.chain] || {
    label: offer.chain.replace('_', ' '),
    badgeClass: 'bg-[#F2EDE4] text-[#5C544B] border-[#E6DFD3]',
    hex: '#4E6E58'
  };

  const currentSrc = candidateUrls[candidateIndex] || null;

  const handleImageError = () => {
    if (candidateIndex < candidateUrls.length - 1) {
      // Automatisk prøv neste kandidat-sti (f.eks. /matplanpluss/data/... -> ./data/...)
      setCandidateIndex((prev) => prev + 1);
    } else {
      setImgLoading(false);
      setImgError(true);
    }
  };

  const zoomIn = () => setZoomLevel((prev) => Math.min(prev + 0.35, 2.5));
  const zoomOut = () => setZoomLevel((prev) => Math.max(prev - 0.35, 0.75));
  const resetZoom = () => setZoomLevel(1);
  const toggleClickZoom = () => setZoomLevel((prev) => (prev > 1.2 ? 1 : 1.7));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="flyer-modal-title"
      className="fixed inset-0 bg-[#26221E]/40 backdrop-blur-md z-50 flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="bg-[#FFFDF9] border border-[#E6DFD3] rounded-3xl max-w-4xl w-full max-h-[96vh] flex flex-col shadow-2xl overflow-hidden text-[#26221E]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Header: Vareinfo, butikkjede og sidetall */}
        <div className="p-4 sm:p-5 border-b border-[#E6DFD3] flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#FFFDF9]">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`text-xs font-semibold px-2.5 py-1 rounded-lg border shadow-sm ${chainInfo.badgeClass}`}
              >
                {chainInfo.label}
              </span>

              {offer.pageNumber && (
                <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-[#F2EDE4] text-[#5C544B] border border-[#E6DFD3]">
                  Kundeavis Side {offer.pageNumber}
                </span>
              )}

              <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-[#EBF1EC] text-[#36513F] border border-[#C9DEC9] flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Verifisert original</span>
              </span>
            </div>

            <h2 id="flyer-modal-title" className="text-base sm:text-lg font-serif font-medium text-[#26221E] truncate">
              {offer.productName}
            </h2>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-[#4E6E58] font-bold text-sm">{offer.offerPrice} kr</span>
              {offer.regularPrice && offer.regularPrice > offer.offerPrice && (
                <span className="text-[#665D53] line-through">{offer.regularPrice} kr</span>
              )}
              {offer.discountAmountNok && offer.discountAmountNok > 0 && (
                <span className="text-[#8F3F29] font-medium">
                  (Spar {offer.discountAmountNok} kr)
                </span>
              )}
              {offer.unitDescription && (
                <span className="text-[#665D53]">• {offer.unitDescription}</span>
              )}
            </div>
          </div>

          {/* Kontrollknapper (Zoom, Ekstern lenke, Lukk) */}
          <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0">
            <div className="flex items-center bg-[#F2EDE4] border border-[#E6DFD3] rounded-xl p-0.5">
              <button
                type="button"
                onClick={zoomOut}
                disabled={zoomLevel <= 0.75}
                title="Zoom ut"
                className="p-2 rounded-lg text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7] disabled:opacity-30 disabled:pointer-events-none transition-colors"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={resetZoom}
                title="Tilbakestill visning"
                className="px-2 py-1 text-[11px] font-bold text-[#5C544B] hover:text-[#26221E] transition-colors"
              >
                {Math.round(zoomLevel * 100)}%
              </button>
              <button
                type="button"
                onClick={zoomIn}
                disabled={zoomLevel >= 2.5}
                title="Zoom inn"
                className="p-2 rounded-lg text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7] disabled:opacity-30 disabled:pointer-events-none transition-colors"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>

            {currentSrc && (
              <a
                href={currentSrc}
                target="_blank"
                rel="noreferrer"
                title="Åpne høyoppløst bilde i ny fane"
                className="p-2 rounded-xl bg-[#F2EDE4] border border-[#E6DFD3] text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7] transition-colors flex items-center justify-center min-h-[40px] min-w-[40px]"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              title="Lukk visning (Esc)"
              className="p-2 rounded-xl bg-[#F2EDE4] hover:bg-[#EAE3D7] text-[#5C544B] hover:text-[#26221E] border border-[#E6DFD3] transition-colors flex items-center justify-center min-h-[40px] min-w-[40px]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 2. Bildevisning (Lightbox med Zoom & Pan) */}
        <div className="relative flex-1 overflow-auto bg-[#EFEAE0] flex items-center justify-center min-h-[350px] p-2 sm:p-4 select-none">
          {currentSrc && !imgError ? (
            <div
              className="relative transition-transform duration-150 ease-out cursor-zoom-in"
              style={{
                transform: `scale(${zoomLevel})`,
                transformOrigin: 'top center'
              }}
              onClick={toggleClickZoom}
            >
              {/* Laster-indikator */}
              {imgLoading && (
                <div className="absolute inset-0 flex items-center justify-center bg-[#FAF7F2]/60 z-10">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#4E6E58]" />
                </div>
              )}

              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={currentSrc}
                alt={`${offer.productName} i kundeavisen for ${chainInfo.label}`}
                onLoad={() => {
                  setImgLoading(false);
                  setImgError(false);
                }}
                onError={handleImageError}
                className="max-h-[72vh] w-auto rounded-xl shadow-lg border border-[#D4CBB9] object-contain mx-auto"
              />
            </div>
          ) : (
            <div className="p-8 text-center text-[#5C544B] space-y-2">
              <AlertCircle className="w-10 h-10 text-[#A64E36] mx-auto" />
              <p className="text-sm font-bold text-[#26221E]">Kunne ikke laste kundeavis-bilde</p>
              <p className="text-xs text-[#5C544B] max-w-sm mx-auto">
                {rawImageUrl
                  ? `Filbanen '${rawImageUrl}' var ikke tilgjengelig.`
                  : 'Dette tilbudet har ingen lagret kundeavis-side.'}
              </p>
            </div>
          )}
        </div>

        {/* 3. Footer: Valideringsdetaljer og veiledning */}
        <div className="p-3.5 sm:p-4 border-t border-[#E6DFD3] bg-[#FFFDF9] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#5C544B]">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 text-[#36513F] font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#4E6E58]" />
              <span>Verifisert fra trykket kundeavis</span>
            </span>
            <span className="hidden sm:inline">•</span>
            <span className="flex items-center gap-1 text-[#5C544B]">
              <Calendar className="w-3.5 h-3.5 text-[#665D53]" />
              <span>
                Gyldig til {new Date(offer.validUntil).toLocaleDateString('no-NO')}
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[#665D53]">
            <span>Trykk på bildet for å zoome</span>
            <span>•</span>
            <span className="text-[#5C544B]">Trykk Esc eller utenfor for å lukke</span>
          </div>
        </div>
      </div>
    </div>
  );
}
