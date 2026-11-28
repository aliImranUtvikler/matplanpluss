'use client';

import React, { useState, useEffect } from 'react';
import { X, RefreshCw, MapPin } from 'lucide-react';
import StoreRouteMap from './StoreRouteMap';
import FlyerPageModal from '../common/FlyerPageModal';
import type { NormalizedOffer, RouteOptimizationResponse } from '../../types/contracts';

interface FloatingRouteMapButtonProps {
  routeData?: RouteOptimizationResponse | null;
  estimatedSavingsNok?: number;
  onSelectOffer?: (offer: NormalizedOffer) => void;
  onTravelModeChange?: (mode: 'DRIVING' | 'WALKING' | 'BICYCLING') => void;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  showFloatingButton?: boolean;
  className?: string;
}

export default function FloatingRouteMapButton({
  routeData,
  estimatedSavingsNok = 0,
  onSelectOffer,
  onTravelModeChange,
  isOpen: controlledIsOpen,
  onOpenChange,
  showFloatingButton = false,
  className = ''
}: FloatingRouteMapButtonProps) {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const [internalRouteData, setInternalRouteData] = useState<RouteOptimizationResponse | null>(null);
  const [selectedFlyerOffer, setSelectedFlyerOffer] = useState<NormalizedOffer | null>(null);

  const isControlled = typeof controlledIsOpen === 'boolean';
  const isOpen = isControlled ? controlledIsOpen : internalIsOpen;

  const setIsOpen = (next: boolean) => {
    if (!isControlled) {
      setInternalIsOpen(next);
    }
    onOpenChange?.(next);
  };

  // Auto-hent rutedata i bakgrunnen hvis forelder ikke har sendt rutedata enda
  useEffect(() => {
    if (routeData) {
      setInternalRouteData(routeData);
      return;
    }

    let isCancelled = false;

    const fetchFallbackRoute = async () => {
      try {
        // 1. Prøv routes-cache.json (statisk lynrask fil)
        const cacheRes = await fetch('./data/routes-cache.json').catch(() =>
          fetch('/data/routes-cache.json')
        );
        if (cacheRes.ok && !isCancelled) {
          const cacheData = await cacheRes.json();
          const resolved = cacheData.userLocation ? cacheData : Object.values(cacheData)[0];
          if (resolved) {
            setInternalRouteData(resolved as RouteOptimizationResponse);
            return;
          }
        }

        // 2. Prøv /api/routes hvis kjører under Node Next server
        const apiRes = await fetch('/api/routes');
        if (apiRes.ok && !isCancelled) {
          const apiData = await apiRes.json();
          if (apiData?.recommendedRoute || apiData?.singleStoreRanking) {
            setInternalRouteData(apiData);
          }
        }
      } catch {
        // Ignorer feil
      }
    };

    fetchFallbackRoute();

    return () => {
      isCancelled = true;
    };
  }, [routeData]);

  // Lukk med Escape-tasten
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const activeRouteData = routeData || internalRouteData;

  // Beregn estimert besparelse
  const displaySavings =
    estimatedSavingsNok > 0
      ? estimatedSavingsNok
      : activeRouteData?.bestComboRoute?.combinedSavingsNok ||
        activeRouteData?.singleStoreRanking?.[0]?.estimatedTotalSavingsNok ||
        65;

  const handleOfferClick = (offer: NormalizedOffer) => {
    setSelectedFlyerOffer(offer);
    onSelectOffer?.(offer);
  };

  return (
    <>
      {/* 1. Valgfri Flytende Chat-boble knapp (skjult som standard for å unngå visuell støy på mobil) */}
      {showFloatingButton && (
        <div className={`fixed bottom-20 md:bottom-6 right-5 z-40 ${className}`}>
          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            aria-label={isOpen ? 'Lukk kart og butikkrute' : 'Åpne butikk-rute og kart'}
            className="relative group w-14 h-14 rounded-full bg-[#4E6E58] shadow-floating flex items-center justify-center text-[#FFFDF9] ring-4 ring-[#FAF7F2] hover:bg-[#3F5B48] active:scale-95 transition-all cursor-pointer"
          >
            {isOpen ? (
              <X className="w-6 h-6 text-[#FFFDF9]" />
            ) : (
              <div className="flex flex-col items-center justify-center">
                <MapPin className="w-6 h-6 text-[#FFFDF9]" />
              </div>
            )}

            {!isOpen && displaySavings > 0 && (
              <span className="absolute -top-2 -left-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F9ECE7] text-[#8F3F29] border border-[#E8CEC5] shadow-sm whitespace-nowrap">
                Spar {Math.round(displaySavings)} kr
              </span>
            )}
          </button>
        </div>
      )}

      {/* 2. Flytende Kart-vindu / Drawer */}
      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-[#26221E]/35 backdrop-blur-sm flex items-end md:items-center justify-center md:justify-end md:p-6 animate-in fade-in duration-200"
          onClick={() => setIsOpen(false)}
        >
          <div
            className="w-full md:max-w-2xl bg-[#FAF7F2] border border-[#E6DFD3] rounded-t-3xl md:rounded-3xl shadow-floating max-h-[92vh] flex flex-col overflow-hidden animate-in slide-in-from-bottom duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 border-b border-[#E6DFD3] flex items-center justify-between bg-[#FFFDF9] shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#EBF1EC] text-[#4E6E58] border border-[#C9DEC9] flex items-center justify-center shrink-0">
                  <MapPin className="w-4 h-4 text-[#4E6E58]" />
                </div>
                <div>
                  <h3 className="font-serif font-medium text-sm sm:text-base text-[#26221E]">
                    Butikk-rute & Lavpriskart
                  </h3>
                  <p className="text-[11px] text-[#5C544B]">
                    Optimalisert rute for dine tilbud • {displaySavings > 0 ? `Spar ${Math.round(displaySavings)} kr` : 'Laveste pris'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title="Lukk kart (Esc)"
                className="p-2 rounded-xl text-[#5C544B] hover:text-[#26221E] bg-[#F2EDE4] hover:bg-[#EAE3D7] border border-[#E6DFD3] min-h-[40px] min-w-[40px] flex items-center justify-center transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Innhold: Det interaktive kartet og rutevelgeren */}
            <div className="flex-1 overflow-y-auto p-2 sm:p-4 space-y-4">
              {activeRouteData ? (
                <StoreRouteMap
                  routeData={activeRouteData}
                  onSelectOffer={handleOfferClick}
                  onTravelModeChange={onTravelModeChange}
                />
              ) : (
                <div className="p-12 text-center text-[#5C544B] flex flex-col items-center justify-center space-y-3">
                  <RefreshCw className="w-8 h-8 animate-spin text-[#4E6E58]" />
                  <p className="text-sm font-medium text-[#26221E]">Laster og optimaliserer butikkrute...</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. Kundeavis Lightbox hvis brukeren trykker på et tilbud i kart-draweret */}
      <FlyerPageModal
        offer={selectedFlyerOffer}
        onClose={() => setSelectedFlyerOffer(null)}
      />
    </>
  );
}
