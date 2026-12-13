'use client';

import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { WeeklyOffersDataset } from '../../types/contracts';

interface OfferStatusBannerProps {
  dataset: WeeklyOffersDataset | null;
}

function formatDayMonth(isoDate?: string): string | null {
  if (!isoDate) return null;
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate;
  return `${match[3]}.${match[2]}`;
}

function formatScannedTimestamp(isoTimestamp?: string): string | null {
  if (!isoTimestamp) return null;
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return null;

  const datePart = date.toLocaleDateString('nb-NO', {
    day: 'numeric',
    month: 'short'
  });
  const timePart = date.toLocaleTimeString('nb-NO', {
    hour: '2-digit',
    minute: '2-digit'
  });

  return `${datePart} kl. ${timePart}`;
}

export default function OfferStatusBanner({ dataset }: OfferStatusBannerProps) {
  if (!dataset) return null;

  const weekNumber = dataset.weekNumber;
  const validUntil = dataset.validUntil || dataset.scanMeta?.validUntil || dataset.offers?.[0]?.validUntil;
  const formattedValidUntil = formatDayMonth(validUntil);
  const lastScannedAt = dataset.scanMeta?.lastScannedAt || dataset.fetchedAt;
  const formattedScannedAt = formatScannedTimestamp(lastScannedAt);

  const scannedPages = dataset.scanMeta?.scannedPagesCount;
  const totalPages = dataset.scanMeta?.totalFlyerPages;
  const offerCount = dataset.offers?.length ?? dataset.totalOffers ?? 0;

  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
  const isExpired = Boolean(validUntil && todayIso > validUntil);

  const isIncomplete =
    Boolean(
      dataset.scanMeta &&
        (!dataset.scanMeta.isComplete ||
          dataset.scanMeta.unscannedPagesCount > 0 ||
          dataset.scanMeta.stoppedDueToQuota ||
          dataset.scanMeta.totalFlyerPages === 0)
    ) || offerCount === 0;

  if (!isExpired && !isIncomplete) {
    return (
      <div
        className="border-b border-[#E6DFD3]/70 pb-2.5 mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#5C544B]"
        aria-label="Tilbudsstatus"
      >
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#26221E]">
          <span className="w-2 h-2 rounded-full bg-[#4E6E58] shrink-0" />
          <span>Tilbud Uke {weekNumber}</span>
        </span>
        <span className="text-[#C7BEB0]">·</span>
        <span className="tabular-nums">{offerCount} veganske tilbud</span>
        {typeof scannedPages === 'number' && typeof totalPages === 'number' && totalPages > 0 && (
          <>
            <span className="text-[#C7BEB0]">·</span>
            <span className="tabular-nums">
              {scannedPages}/{totalPages} sider lest av KI
            </span>
          </>
        )}
        {formattedScannedAt && (
          <>
            <span className="text-[#C7BEB0]">·</span>
            <span className="text-[#665D53]">Sist skannet {formattedScannedAt}</span>
          </>
        )}
      </div>
    );
  }

  let warningTitle = `Ufullstendig tilbudsskanning (${scannedPages ?? 0} av ${totalPages ?? 0} sider lest av KI)`;
  if (isExpired) {
    warningTitle = formattedValidUntil
      ? `Ukens tilbud er utløpt (Uke ${weekNumber}, gjaldt til ${formattedValidUntil})`
      : `Ukens tilbud er utløpt (Uke ${weekNumber})`;
  } else if (dataset.scanMeta?.stoppedDueToQuota) {
    warningTitle = `Ufullstendig tilbudsskanning (${scannedPages ?? 0} av ${totalPages ?? 0} sider lest — stoppet av KI-kvote)`;
  }

  return (
    <div
      className="bg-[#FDF6E3] border border-[#E5CE8F] text-[#7A4F12] rounded-2xl px-3.5 py-2.5 mb-4 flex items-start gap-2.5"
      role="status"
      aria-label="Tilbudsstatus advarsel"
    >
      <AlertTriangle className="w-4 h-4 text-[#B47B1E] shrink-0 mt-0.5" />
      <div className="min-w-0">
        <p className="text-xs font-semibold leading-snug text-[#7A4F12]">{warningTitle}</p>
        <p className="text-[11px] text-[#8E6220] mt-0.5 leading-snug tabular-nums">
          Uke {weekNumber} · {offerCount} veganske tilbud
          {typeof scannedPages === 'number' && typeof totalPages === 'number'
            ? ` · ${scannedPages}/${totalPages} sider lest`
            : ''}
          {formattedScannedAt ? ` · Sist skannet ${formattedScannedAt}` : ''}
        </p>
      </div>
    </div>
  );
}
