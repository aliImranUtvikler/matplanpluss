'use client';

import React, { useState, useMemo, useEffect } from 'react';
import {
  PackageCheck,
  PackageX,
  Search,
  Dumbbell,
  Flame,
  Wheat,
  Activity,
  CheckCircle2,
  RefreshCw,
  AlertCircle,
  Plus,
  Pencil,
  Trash2,
  X,
  Save
} from 'lucide-react';
import type { InventoryItem, OfferCategory } from '../../types/contracts';
import { type GoogleUserProfile, isDemoAccount } from '../../services/auth/googleSsoService';
import type { UserDashboardData } from '../../services/db/userDatabaseService';
import {
  saveUserDashboard,
  syncInventoryWithUserStock
} from '../../services/db/userDatabaseService';

interface InventoryViewProps {
  currentUser?: GoogleUserProfile;
  dashboard?: UserDashboardData;
  onDashboardUpdated?: (updated: UserDashboardData) => void;
  onInventoryUpdated?: () => void;
  className?: string;
}

interface InventorySummary {
  total: number;
  inStock: number;
  outOfStock: number;
  byCategory: Record<OfferCategory, { total: number; inStock: number }>;
}

const CATEGORIES: Array<{ key: 'Alle' | OfferCategory; label: string }> = [
  { key: 'Alle', label: 'Alle varer' },
  { key: 'Tørrvarer/Belgvekster', label: 'Tørrvarer & Belgvekster' },
  { key: 'Kjøl/Tofu', label: 'Kjøl & Tofu' },
  { key: 'Frukt & Grønt', label: 'Frukt & Grønt' },
  { key: 'Krydder/Sauser', label: 'Krydder & Sauser' },
  { key: 'Annet', label: 'Annet' }
];

const ITEM_CATEGORIES: OfferCategory[] = [
  'Tørrvarer/Belgvekster',
  'Kjøl/Tofu',
  'Frukt & Grønt',
  'Krydder/Sauser',
  'Annet'
];

export default function InventoryView({
  currentUser,
  dashboard,
  onDashboardUpdated,
  onInventoryUpdated,
  className = ''
}: InventoryViewProps) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Filter & Søk
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<'Alle' | OfferCategory>('Alle');
  const [stockFilter, setStockFilter] = useState<'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK'>('ALL');

  // Modal State for Ny/Rediger matvare
  const [isItemModalOpen, setIsItemModalOpen] = useState<boolean>(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [formName, setFormName] = useState<string>('');
  const [formProtein, setFormProtein] = useState<number | string>(15);
  const [formKcal, setFormKcal] = useState<number | string>(120);
  const [formCategory, setFormCategory] = useState<OfferCategory>('Tørrvarer/Belgvekster');
  const [formInStock, setFormInStock] = useState<boolean>(true);
  const [formIsCarbBase, setFormIsCarbBase] = useState<boolean>(false);
  const [formIsGutHealth, setFormIsGutHealth] = useState<boolean>(false);
  const [isSavingItem, setIsSavingItem] = useState<boolean>(false);
  const [isDeletingItem, setIsDeletingItem] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Hjelpefunksjon for å beregne summary lokalt
  const computeLocalSummary = (itemList: InventoryItem[]): InventorySummary => {
    const inStock = itemList.filter((i) => i.inStock).length;
    const byCategory: Record<OfferCategory, { total: number; inStock: number }> = {
      'Frukt & Grønt': { total: 0, inStock: 0 },
      'Tørrvarer/Belgvekster': { total: 0, inStock: 0 },
      'Kjøl/Tofu': { total: 0, inStock: 0 },
      'Krydder/Sauser': { total: 0, inStock: 0 },
      'Annet': { total: 0, inStock: 0 }
    };
    for (const item of itemList) {
      if (!byCategory[item.category]) {
        byCategory[item.category] = { total: 0, inStock: 0 };
      }
      byCategory[item.category].total++;
      if (item.inStock) byCategory[item.category].inStock++;
    }
    return {
      total: itemList.length,
      inStock,
      outOfStock: itemList.length - inStock,
      byCategory
    };
  };

  // Hent inventar ved oppstart (med synkronisering mot brukerens lagrede stockMap og customInventoryItems)
  const loadInventory = async () => {
    setLoading(true);
    setError(null);

    let rawItems: InventoryItem[] = [];

    // 1. Sjekk først om sky-dashboardet fra Supabase allerede har tilpassede varer
    if (dashboard?.customInventoryItems && Array.isArray(dashboard.customInventoryItems) && dashboard.customInventoryItems.length > 0) {
      rawItems = [...dashboard.customInventoryItems];
    } else if (!isDemoAccount(currentUser) && dashboard?.inventoryInitialized) {
      // For ekte innloggede brukere med initialisert privat eller felles database:
      // Start med tomt skap så brukeren eier sine egne matvarer fremfor å arve forfatterens kjøleskap
      rawItems = [];
    } else {
      // 2. Demo-kontoer eller uinitialisert lokal visning: hent forhåndsdefinerte varer
      try {
        const res = await fetch('/api/inventory');
        if (res.ok) {
          const data = await res.json();
          rawItems = data.items || [];
        } else {
          throw new Error('API feilet');
        }
      } catch {
        // Fallback til statisk public/data/inventory.json
        try {
          const staticRes = await fetch('./data/inventory.json')
            .catch(() => fetch('/matplanpluss/data/inventory.json'))
            .catch(() => fetch('/data/inventory.json'));
          if (staticRes.ok) {
            rawItems = (await staticRes.json()) as InventoryItem[];
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Feil ved lasting av inventar');
        }
      }
    }

    // Synkroniser med brukerens personlige stockMap dersom tilgjengelig (overstyrer alltid base inStock)
    if (dashboard?.inventoryStockMap && rawItems.length > 0) {
      rawItems = syncInventoryWithUserStock(rawItems, dashboard.inventoryStockMap);
    }

    setItems(rawItems);
    setSummary(computeLocalSummary(rawItems));
    setLoading(false);
  };

  // Fyll inn forslag til basisvarer på forespørsel
  const handlePopulateSuggestedItems = async () => {
    try {
      setLoading(true);
      const staticRes = await fetch('./data/inventory.json')
        .catch(() => fetch('/matplanpluss/data/inventory.json'))
        .catch(() => fetch('/data/inventory.json'));
      if (staticRes.ok) {
        const defaultItems = (await staticRes.json()) as InventoryItem[];
        // Sett inStock = false for alle forslag så brukeren kan huke av det de faktisk har
        const initialItems = defaultItems.map((item) => ({ ...item, inStock: false }));
        setItems(initialItems);
        setSummary(computeLocalSummary(initialItems));

        if (dashboard && onDashboardUpdated) {
          const updatedDashboard = await saveUserDashboard(dashboard.userId, {
            email: currentUser?.email || dashboard.email,
            customInventoryItems: initialItems,
            inventoryStockMap: {}
          });
          onDashboardUpdated(updatedDashboard);
        }
        onInventoryUpdated?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke hente forslag til basisvarer');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInventory();
  }, [dashboard?.userId, dashboard?.updatedAt]);

  // Lynrask optimistisk toggle for "På lager" med per-bruker lagring
  const toggleInStock = async (item: InventoryItem) => {
    const newStatus = !item.inStock;

    // 1. Optimistisk UI-oppdatering (0 ms)
    const updated = items.map((it) => (it.id === item.id ? { ...it, inStock: newStatus } : it));
    setItems(updated);
    setSummary(computeLocalSummary(updated));

    // Lagre i localStorage
    if (typeof window !== 'undefined') {
      localStorage.setItem('user_inventory', JSON.stringify(updated));
    }

    // Lagre i brukerens personlige dashboard og Supabase
    if (dashboard && onDashboardUpdated) {
      const updatedStockMap = {
        ...dashboard.inventoryStockMap,
        [item.id]: newStatus
      };
      try {
        const updatedDashboard = await saveUserDashboard(dashboard.userId, {
          email: currentUser?.email || dashboard.email,
          customInventoryItems: updated,
          inventoryStockMap: updatedStockMap
        });
        onDashboardUpdated(updatedDashboard);
      } catch {
        // Ignorer feil
      }
    }

    // 2. Bakgrunnskall mot PATCH /api/inventory (hvis backend kjører)
    try {
      await fetch('/api/inventory', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, inStock: newStatus })
      });
    } catch {
      // Ignorer feil på statisk GitHub Pages
    }

    onInventoryUpdated?.();
  };

  // Åpne modal for å legge til ny matvare
  const handleOpenAddModal = () => {
    setEditingItem(null);
    setFormName('');
    setFormProtein(15);
    setFormKcal(120);
    setFormCategory('Tørrvarer/Belgvekster');
    setFormInStock(true);
    setFormIsCarbBase(false);
    setFormIsGutHealth(false);
    setModalError(null);
    setIsItemModalOpen(true);
  };

  // Åpne modal for å redigere eksisterende matvare
  const handleOpenEditModal = (item: InventoryItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingItem(item);
    setFormName(item.name);
    setFormProtein(item.proteinPer100g);
    setFormKcal(item.kcalPer100g);
    setFormCategory(item.category);
    setFormInStock(item.inStock);
    setFormIsCarbBase(Boolean(item.isCarbBase));
    setFormIsGutHealth(Boolean(item.isGutHealthBooster));
    setModalError(null);
    setIsItemModalOpen(true);
  };

  // Lukk modal
  const handleCloseModal = () => {
    if (isSavingItem || isDeletingItem) return;
    setIsItemModalOpen(false);
    setEditingItem(null);
    setModalError(null);
  };

  // Lagre eller oppdatere matvare (med API, offline localStorage og Dashboard sync)
  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      setModalError('Vennligst oppgi et matvarenavn.');
      return;
    }

    setIsSavingItem(true);
    setModalError(null);

    const generatedId = editingItem
      ? editingItem.id
      : formName
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9æøå]/gi, '-')
          .replace(/-+/g, '-');

    const itemToSave: InventoryItem = {
      id: generatedId,
      name: formName.trim(),
      proteinPer100g: Number(formProtein) || 0,
      kcalPer100g: Number(formKcal) || 0,
      category: formCategory,
      inStock: formInStock,
      isCarbBase: formIsCarbBase,
      isGutHealthBooster: formIsGutHealth,
      searchKeywords: editingItem?.searchKeywords?.length
        ? editingItem.searchKeywords
        : [formName.toLowerCase().trim()]
    };

    // 1. Optimistisk oppdatering i lokal state
    let updatedList: InventoryItem[];
    if (editingItem) {
      updatedList = items.map((it) => (it.id === editingItem.id ? itemToSave : it));
    } else {
      const exists = items.some((it) => it.id === itemToSave.id);
      if (exists) {
        updatedList = items.map((it) => (it.id === itemToSave.id ? itemToSave : it));
      } else {
        updatedList = [itemToSave, ...items];
      }
    }

    setItems(updatedList);
    setSummary(computeLocalSummary(updatedList));

    // Lagre i localStorage for frakoblet / GitHub Pages-støtte
    if (typeof window !== 'undefined') {
      localStorage.setItem('user_inventory', JSON.stringify(updatedList));
    }

    // Synkroniser med brukerens personlige dashboard og Supabase
    if (dashboard && onDashboardUpdated) {
      const updatedStockMap = {
        ...dashboard.inventoryStockMap,
        [itemToSave.id]: itemToSave.inStock
      };
      try {
        const updatedDashboard = await saveUserDashboard(dashboard.userId, {
          email: currentUser?.email || dashboard.email,
          customInventoryItems: updatedList,
          inventoryStockMap: updatedStockMap
        });
        onDashboardUpdated(updatedDashboard);
      } catch {}
    }

    // 2. Bakgrunnskall mot backend PUT/POST /api/inventory
    try {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'upsert', item: itemToSave })
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.items) && data.items.length > 0) {
          setItems(data.items);
          setSummary(computeLocalSummary(data.items));
          if (typeof window !== 'undefined') {
            localStorage.setItem('user_inventory', JSON.stringify(data.items));
          }
        }
      }
    } catch {
      // Ignorer nettverksfeil ved statisk kjøring
    }

    setIsSavingItem(false);
    setIsItemModalOpen(false);
    setEditingItem(null);
    onInventoryUpdated?.();
  };

  // Slette matvare (med bekreftelse, API-kall og Dashboard sync)
  const handleDeleteItem = async () => {
    if (!editingItem) return;

    const confirmed = window.confirm(
      `Er du sikker på at du vil fjerne "${editingItem.name}" fra kjøkkenskapet?`
    );
    if (!confirmed) return;

    setIsDeletingItem(true);
    setModalError(null);

    // 1. Optimistisk sletting lokalt
    const updatedList = items.filter((it) => it.id !== editingItem.id);
    setItems(updatedList);
    setSummary(computeLocalSummary(updatedList));

    if (typeof window !== 'undefined') {
      localStorage.setItem('user_inventory', JSON.stringify(updatedList));
    }

    // Synkroniser fjerning med brukerens dashboard og Supabase
    if (dashboard && onDashboardUpdated) {
      const updatedStockMap = { ...dashboard.inventoryStockMap };
      delete updatedStockMap[editingItem.id];
      try {
        const updatedDashboard = await saveUserDashboard(dashboard.userId, {
          email: currentUser?.email || dashboard.email,
          customInventoryItems: updatedList,
          inventoryStockMap: updatedStockMap
        });
        onDashboardUpdated(updatedDashboard);
      } catch {}
    }

    // 2. Kall mot backend API
    try {
      await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', id: editingItem.id })
      });
    } catch {
      // Ignorer nettverksfeil ved statisk kjøring
    }

    setIsDeletingItem(false);
    setIsItemModalOpen(false);
    setEditingItem(null);
    onInventoryUpdated?.();
  };

  // Beregnet proteintetthet i % av energien for sanntidsvisning i modalen
  const modalProteinRatio = useMemo(() => {
    const p = Number(formProtein) || 0;
    const k = Number(formKcal) || 0;
    if (k <= 0) return 0;
    return Math.min(100, Math.round(((p * 4) / k) * 100));
  }, [formProtein, formKcal]);

  // Filtrert liste
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (selectedCategory !== 'Alle' && item.category !== selectedCategory) {
        return false;
      }
      if (stockFilter === 'IN_STOCK' && !item.inStock) return false;
      if (stockFilter === 'OUT_OF_STOCK' && item.inStock) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchName = item.name.toLowerCase().includes(q);
        const matchKeywords = item.searchKeywords?.some((k) => k.toLowerCase().includes(q));
        if (!matchName && !matchKeywords) return false;
      }

      return true;
    });
  }, [items, selectedCategory, stockFilter, searchQuery]);

  return (
    <div className={`space-y-4 max-w-4xl mx-auto ${className}`}>
      {/* 1. Header & Nøkkeltall-dashboard (Støyfritt og rent i Nordisk Salvie & Alabaster) */}
      <div className="bg-transparent sm:bg-[#FFFDF9] border-0 sm:border sm:border-[#E6DFD3] rounded-none sm:rounded-3xl p-0 sm:p-5 shadow-none sm:shadow-soft-card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E6DFD3]">
          <div>
            <h2 className="text-xl sm:text-2xl font-serif font-medium text-[#26221E] tracking-tight">
              Kjøkkenskap & Lagerstatus
            </h2>
            <p className="text-xs sm:text-sm text-[#5C544B] mt-0.5">
              Huk av hva du allerede har. Handlelisten og tilbudsrutingen oppdateres umiddelbart.
            </p>
          </div>

          <div className="flex items-center gap-2.5 self-start sm:self-auto">
            {summary && (
              <span className="text-xs font-semibold px-3 py-1.5 rounded-full bg-[#EBF1EC] text-[#36513F] border border-[#C9DEC9] hidden sm:inline-block tabular-nums">
                {summary.inStock} av {summary.total} på lager ({summary.total > 0 ? Math.round((summary.inStock / summary.total) * 100) : 0}%)
              </span>
            )}
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="flex items-center gap-2 px-4 py-2 bg-[#4E6E58] hover:bg-[#3F5B48] text-[#FFFDF9] text-xs sm:text-sm font-medium rounded-2xl transition-all shadow-sm active:scale-95 min-h-[44px]"
            >
              <Plus className="w-4 h-4" />
              <span>Ny matvare</span>
            </button>
          </div>
        </div>

        {/* Nøkkeltall-brikker */}
        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5">
            <div className="bg-[#FFFDF9] p-3 rounded-2xl border border-[#E6DFD3] text-center">
              <span className="text-[10px] font-semibold text-[#665D53] uppercase tracking-wider block">
                Totalt i basen
              </span>
              <span className="text-xl font-bold text-[#26221E] tabular-nums block mt-0.5">{summary.total} varer</span>
            </div>

            <div className="bg-[#FFFDF9] p-3 rounded-2xl border border-[#C9DEC9] text-center">
              <span className="text-[10px] font-semibold text-[#36513F] uppercase tracking-wider block">
                På lager i huset
              </span>
              <span className="text-xl font-bold text-[#36513F] tabular-nums block mt-0.5">{summary.inStock} varer</span>
            </div>

            <div className="bg-[#FFFDF9] p-3 rounded-2xl border border-[#E8CEC5] text-center">
              <span className="text-[10px] font-semibold text-[#8F3F29] uppercase tracking-wider block">
                Mangler / Kjøpes
              </span>
              <span className="text-xl font-bold text-[#8F3F29] tabular-nums block mt-0.5">{summary.outOfStock} varer</span>
            </div>

            <div className="bg-[#FFFDF9] p-3 rounded-2xl border border-[#E6DFD3] text-center">
              <span className="text-[10px] font-semibold text-[#35515F] uppercase tracking-wider block">
                Trygghet
              </span>
              <span className="text-xl font-bold text-[#35515F] block mt-0.5">100% Peanøttfri</span>
            </div>
          </div>
        )}
      </div>

      {/* 2. Søkefelt, Ny Matvare-knapp & Filterpiller */}
      <div className="bg-transparent sm:bg-[#FFFDF9] border-0 sm:border sm:border-[#E6DFD3] rounded-none sm:rounded-3xl p-0 sm:p-4 shadow-none sm:shadow-soft-card space-y-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          {/* Søkefelt */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#665D53] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Søk i skapet (f.eks. tofu, linser, ris, spinat)..."
              className="w-full bg-[#FAF7F2] border border-[#E6DFD3] rounded-2xl pl-10 pr-4 py-3 text-base text-[#26221E] placeholder-[#665D53] focus:outline-none focus:border-[#4E6E58] min-h-[48px]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#665D53] hover:text-[#26221E] text-xs p-1"
              >
                ✕
              </button>
            )}
          </div>

          {/* Status-filter */}
          <div className="flex items-center gap-1 p-1 bg-[#F2EDE4] border border-[#E6DFD3] rounded-2xl self-start sm:self-auto shrink-0">
            <button
              type="button"
              onClick={() => setStockFilter('ALL')}
              className={`px-3 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                stockFilter === 'ALL'
                  ? 'bg-[#4E6E58] text-[#FFFDF9] shadow-sm'
                  : 'text-[#5C544B] hover:text-[#26221E]'
              }`}
            >
              Alle ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('IN_STOCK')}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                stockFilter === 'IN_STOCK'
                  ? 'bg-[#4E6E58] text-[#FFFDF9] shadow-sm'
                  : 'text-[#5C544B] hover:text-[#26221E]'
              }`}
            >
              <PackageCheck className="w-3.5 h-3.5" />
              <span>På lager ({summary?.inStock ?? 0})</span>
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('OUT_OF_STOCK')}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition-all min-h-[44px] ${
                stockFilter === 'OUT_OF_STOCK'
                  ? 'bg-[#A64E36] text-[#FFFDF9] shadow-sm'
                  : 'text-[#5C544B] hover:text-[#26221E]'
              }`}
            >
              <PackageX className="w-3.5 h-3.5" />
              <span>Mangler ({summary?.outOfStock ?? 0})</span>
            </button>
          </div>
        </div>

        {/* Kategori-faner */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none -mx-2 px-2 sm:mx-0 sm:px-0">
          {CATEGORIES.map((cat) => {
            const isSelected = selectedCategory === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setSelectedCategory(cat.key)}
                className={`px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all min-h-[44px] border ${
                  isSelected
                    ? 'bg-[#EBF1EC] border-[#4E6E58] text-[#36513F]'
                    : 'bg-[#F2EDE4] border-[#E6DFD3] text-[#5C544B] hover:text-[#26221E] hover:bg-[#EAE3D7]'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Vareliste */}
      {loading ? (
        <div className="bg-[#FFFDF9] border border-[#E6DFD3] rounded-3xl p-12 text-center text-[#5C544B] flex flex-col items-center justify-center min-h-[240px] shadow-soft-card">
          <RefreshCw className="w-8 h-8 animate-spin text-[#4E6E58] mb-3" />
          <p className="text-sm">Laster kjøkkenskapet...</p>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-[#FFFDF9] border border-[#E6DFD3] rounded-3xl p-8 sm:p-12 text-center text-[#26221E] shadow-soft-card space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[#EBF1EC] text-[#4E6E58] flex items-center justify-center mx-auto mb-2">
            <PackageCheck className="w-7 h-7" />
          </div>
          <h3 className="font-serif text-2xl font-normal text-[#26221E]">
            {dashboard?.household ? 'Felles kjøkkenskap er klart' : 'Ditt private kjøkkenskap er klart'}
          </h3>
          <p className="text-sm text-[#5C544B] max-w-md mx-auto">
            Legg inn det dere faktisk har hjemme, eller start med et forslag til basisvarer for å spare tid.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={handleOpenAddModal}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#4E6E58] hover:bg-[#3F5B48] text-[#FFFDF9] text-sm font-semibold rounded-2xl transition-all shadow-sm min-h-[48px]"
            >
              <Plus className="w-4 h-4" />
              <span>+ Legg til matvare</span>
            </button>
            <button
              type="button"
              onClick={handlePopulateSuggestedItems}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#F2EDE4] hover:bg-[#EAE3D7] border border-[#E6DFD3] text-[#5C544B] text-sm font-medium rounded-2xl transition-all min-h-[48px]"
            >
              <span>Fyll inn forslag til basisvarer (valgfritt)</span>
            </button>
          </div>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-[#FFFDF9] border border-[#E6DFD3] rounded-3xl p-12 text-center text-[#5C544B] space-y-3 shadow-soft-card">
          <PackageX className="w-10 h-10 text-[#D4CBB9] mx-auto mb-2" />
          <p className="text-sm font-semibold text-[#26221E]">Ingen varer matcher filteret</p>
          <p className="text-xs text-[#5C544B]">
            Finner du ikke varen du ser etter? Legg den til med knappen nedenfor.
          </p>
          <button
            type="button"
            onClick={handleOpenAddModal}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#4E6E58] hover:bg-[#3F5B48] text-[#FFFDF9] text-xs font-medium rounded-xl transition-all shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>Legg til ny matvare</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-0 sm:gap-2.5 divide-y divide-[#E6DFD3] sm:divide-y-0 border-y sm:border-y-0 border-[#E6DFD3]">
          {filteredItems.map((item) => {
            return (
              <div
                key={item.id}
                onClick={() => toggleInStock(item)}
                className={`cursor-pointer group select-none py-3 px-1 sm:p-4 rounded-none sm:rounded-2xl border-0 sm:border transition-all duration-150 flex items-center justify-between min-h-[56px] ${
                  item.inStock
                    ? 'bg-transparent sm:bg-[#FFFDF9] border-[#E6DFD3] shadow-none sm:shadow-soft-card'
                    : 'bg-transparent sm:bg-[#FAF7F2] border-[#E6DFD3] opacity-80 hover:opacity-100'
                }`}
              >
                {/* Varenavn og detaljer */}
                <div className="space-y-0.5 min-w-0 pr-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[#665D53] block">
                    {item.category}
                  </span>
                  <h3 className={`font-semibold text-sm truncate ${item.inStock ? 'text-[#26221E]' : 'text-[#5C544B]'}`}>
                    {item.name}
                  </h3>
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-[#5C544B] tabular-nums">
                    <span>{item.proteinPer100g}g protein</span>
                    <span>•</span>
                    <span>{item.kcalPer100g} kcal</span>
                    {item.isCarbBase && <span className="text-[#8F3F29] font-medium">• Karbobase</span>}
                    {item.isGutHealthBooster && (
                      <span className="text-[#36513F] font-medium">• Gut Health</span>
                    )}
                  </div>
                </div>

                {/* Handlinger: Rediger-knapp + Toggle Switch */}
                <div className="shrink-0 flex items-center gap-1.5">
                  <button
                    type="button"
                    title={`Rediger ${item.name}`}
                    onClick={(e) => handleOpenEditModal(item, e)}
                    className="p-2.5 rounded-xl text-[#665D53] hover:text-[#26221E] hover:bg-[#F2EDE4] transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>

                  <div
                    className={`w-12 h-7 rounded-full transition-colors relative flex items-center px-1 ${
                      item.inStock ? 'bg-[#4E6E58]' : 'bg-[#D4CBB9]'
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-full bg-[#FFFDF9] transition-transform shadow-sm ${
                        item.inStock ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 4. Modal / Bottom-Sheet: Legg til eller rediger matvare */}
      {isItemModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 bg-[#26221E]/35 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-200"
          onClick={handleCloseModal}
        >
          <div
            className="bg-[#FFFDF9] border border-[#E6DFD3] w-full max-w-lg rounded-t-3xl sm:rounded-3xl p-6 shadow-floating space-y-5 max-h-[90vh] overflow-y-auto text-[#26221E]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-[#E6DFD3]">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-[#EBF1EC] border border-[#C9DEC9] flex items-center justify-center text-[#4E6E58]">
                  {editingItem ? <Pencil className="w-4 h-4" /> : <Plus className="w-5 h-5" />}
                </div>
                <div>
                  <h3 className="font-serif font-medium text-lg text-[#26221E]">
                    {editingItem ? 'Rediger matvare' : 'Legg til ny matvare'}
                  </h3>
                  <p className="text-xs text-[#5C544B]">
                    {editingItem
                      ? 'Oppdater næringsverdier, kategori eller egenskaper'
                      : 'Legges til i kjøkkenskapet og persisteres i databasen'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                disabled={isSavingItem || isDeletingItem}
                className="w-9 h-9 rounded-full bg-[#F2EDE4] hover:bg-[#EAE3D7] text-[#5C544B] hover:text-[#26221E] border border-[#E6DFD3] flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Feilmelding */}
            {modalError && (
              <div className="p-3 rounded-2xl bg-[#FBEFEF] border border-[#E8C5C7] text-[#8B3337] text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            {/* Skjema */}
            <form onSubmit={handleSaveItem} className="space-y-4">
              {/* Varenavn */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[#5C544B] uppercase tracking-wider block">
                  Matvarenavn
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="f.eks. Økologisk Tofu, Svarte Bønner, Havregryn"
                  className="w-full bg-[#FAF7F2] border border-[#E6DFD3] rounded-2xl px-4 py-3 text-base text-[#26221E] placeholder-[#665D53] focus:outline-none focus:border-[#4E6E58] min-h-[48px]"
                />
              </div>

              {/* Protein & Kcal */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#5C544B] uppercase tracking-wider flex items-center gap-1">
                    <Dumbbell className="w-3.5 h-3.5 text-[#4E6E58]" />
                    <span>Protein (g/100g)</span>
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="100"
                    required
                    value={formProtein}
                    onChange={(e) => setFormProtein(e.target.value)}
                    className="w-full bg-[#FAF7F2] border border-[#E6DFD3] rounded-2xl px-4 py-3 text-base text-[#26221E] placeholder-[#665D53] focus:outline-none focus:border-[#4E6E58] min-h-[48px]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#5C544B] uppercase tracking-wider flex items-center gap-1">
                    <Flame className="w-3.5 h-3.5 text-[#8F3F29]" />
                    <span>Kcal (per 100g)</span>
                  </label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="1000"
                    required
                    value={formKcal}
                    onChange={(e) => setFormKcal(e.target.value)}
                    className="w-full bg-[#FAF7F2] border border-[#E6DFD3] rounded-2xl px-4 py-3 text-base text-[#26221E] placeholder-[#665D53] focus:outline-none focus:border-[#4E6E58] min-h-[48px]"
                  />
                </div>
              </div>

              {/* Live Proteintetthet Chip */}
              <div className="bg-[#FAF7F2] border border-[#E6DFD3] rounded-2xl p-3 flex items-center justify-between text-xs">
                <span className="text-[#5C544B] font-medium">Beregnet proteintetthet:</span>
                <span className="font-semibold px-2.5 py-1 rounded-full bg-[#EBF1EC] text-[#36513F] border border-[#C9DEC9]">
                  {modalProteinRatio}% av energien fra protein
                </span>
              </div>

              {/* Kategori-velger */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[#5C544B] uppercase tracking-wider block">
                  Kategori
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {ITEM_CATEGORIES.map((cat) => {
                    const isSelected = formCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setFormCategory(cat)}
                        className={`px-3 py-2.5 rounded-xl text-xs font-medium text-center transition-all min-h-[44px] border ${
                          isSelected
                            ? 'bg-[#EBF1EC] border-[#4E6E58] text-[#36513F] font-semibold'
                            : 'bg-[#F2EDE4] border-[#E6DFD3] text-[#5C544B] hover:text-[#26221E]'
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Toggles for egenskaper */}
              <div className="space-y-2 pt-2 border-t border-[#E6DFD3]">
                {/* På lager */}
                <label className="flex items-center justify-between p-3 rounded-2xl bg-[#FAF7F2] border border-[#E6DFD3] cursor-pointer min-h-[48px]">
                  <div className="space-y-0.5">
                    <span className="text-xs font-semibold text-[#26221E] block">På lager i huset nå</span>
                    <span className="text-[11px] text-[#5C544B] block">
                      Huk av hvis du allerede har varen stående i skapet
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={formInStock}
                    onChange={(e) => setFormInStock(e.target.checked)}
                    className="w-5 h-5 accent-[#4E6E58] rounded cursor-pointer"
                  />
                </label>

                {/* Karbobase */}
                <label className="flex items-center justify-between p-3 rounded-2xl bg-[#FAF7F2] border border-[#E6DFD3] cursor-pointer min-h-[48px]">
                  <div className="space-y-0.5">
                    <span className="text-xs font-semibold text-[#8F3F29] flex items-center gap-1.5">
                      <Wheat className="w-3.5 h-3.5" />
                      <span>Fast Karbobase</span>
                    </span>
                    <span className="text-[11px] text-[#5C544B] block">
                      For f.eks. ris, quinoa, fullkornspasta, poteter og havre
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={formIsCarbBase}
                    onChange={(e) => setFormIsCarbBase(e.target.checked)}
                    className="w-5 h-5 accent-[#A64E36] rounded cursor-pointer"
                  />
                </label>

                {/* Gut Health */}
                <label className="flex items-center justify-between p-3 rounded-2xl bg-[#FAF7F2] border border-[#E6DFD3] cursor-pointer min-h-[48px]">
                  <div className="space-y-0.5">
                    <span className="text-xs font-semibold text-[#36513F] flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5" />
                      <span>Gut Health Booster</span>
                    </span>
                    <span className="text-[11px] text-[#5C544B] block">
                      For f.eks. fermentert mat, chiafrø, linfrø og probiotiske kilder
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={formIsGutHealth}
                    onChange={(e) => setFormIsGutHealth(e.target.checked)}
                    className="w-5 h-5 accent-[#4E6E58] rounded cursor-pointer"
                  />
                </label>
              </div>

              {/* Handlingsknapper */}
              <div className="flex items-center justify-between gap-3 pt-3">
                {editingItem ? (
                  <button
                    type="button"
                    onClick={handleDeleteItem}
                    disabled={isSavingItem || isDeletingItem}
                    className="flex items-center gap-2 px-4 py-3 rounded-2xl bg-[#FBEFEF] border border-[#E8C5C7] hover:bg-[#F7E1E2] text-[#8B3337] font-semibold text-xs transition-colors min-h-[48px]"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{isDeletingItem ? 'Sletter...' : 'Slett'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleCloseModal}
                    className="px-4 py-3 rounded-2xl bg-[#F2EDE4] hover:bg-[#EAE3D7] text-[#5C544B] font-semibold text-xs border border-[#E6DFD3] transition-colors min-h-[48px]"
                  >
                    Avbryt
                  </button>
                )}

                <button
                  type="submit"
                  disabled={isSavingItem || isDeletingItem}
                  className="flex-1 flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-[#4E6E58] hover:bg-[#3F5B48] text-[#FFFDF9] font-semibold text-sm shadow-sm transition-all active:scale-98 min-h-[48px]"
                >
                  {isSavingItem ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Lagrer...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-4 h-4" />
                      <span>{editingItem ? 'Oppdater matvare' : 'Lagre matvare'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
