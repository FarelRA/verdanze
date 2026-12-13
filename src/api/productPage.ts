import type { Page } from 'playwright-core';
import {
  collectIndexedList,
  findInComponents,
  findPdpMainInfoPrefix,
  objectAt,
  resolveRef,
} from './apolloCache.js';

/**
 * Runs in the page. Reads the OpenGraph/Twitter meta tags the PDP ships.
 * Top-level on purpose: serialized into the page by Playwright.
 */
function extractMeta(): Record<string, string | undefined> {
  const wanted = [
    'og:title',
    'twitter:data1',
    'product:price:amount',
    'og:image',
    'twitter:data2',
    'og:description',
  ];
  const out: Record<string, string | undefined> = {};
  for (const key of wanted) {
    const el = document.querySelector(`meta[property="${key}"], meta[name="${key}"]`);
    out[key] = el?.getAttribute('content') ?? undefined;
  }
  return out;
}

export function pageMeta(page: Page): Promise<Record<string, string | undefined>> {
  return page.evaluate(extractMeta);
}

/**
 * Locate the `pdpBasicInfo{id}` entry inside a parsed Apollo cache.
 */
export function findBasicInfo(cacheObj: Record<string, unknown>): {
  key: string;
  data: Record<string, unknown>;
} | null {
  const keys = Object.keys(cacheObj);
  const biKey = keys.find((k) => /^pdpBasicInfo\d+$/.test(k));
  if (!biKey) return null;
  const biData = cacheObj[biKey];
  if (!biData || typeof biData !== 'object') return null;
  return { key: biKey, data: biData as Record<string, unknown> };
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** The seller’s full description from the page cache components. */
export function extractDescription(cacheObj: Record<string, unknown>): string | null {
  const prefix = findPdpMainInfoPrefix(cacheObj);
  if (!prefix) return null;
  const desc = findInComponents(cacheObj, prefix, 'productDetailDescription');
  if (!desc) return null;
  const content = str(desc.content).trim();
  return content || null;
}

export interface SpecRow {
  title: string;
  value: string;
  url: string;
}

/** The labelled spec rows shown under a product (Kondisi, Min order, …). */
export function extractSpecs(cacheObj: Record<string, unknown>): SpecRow[] {
  const prefix = findPdpMainInfoPrefix(cacheObj);
  if (!prefix) return [];
  return collectIndexedList(cacheObj, prefix, 'content')
    .map((row) => ({
      title: str(row.title),
      value: str(row.subtitle),
      url: str(row.applink),
    }))
    .filter((row) => row.title !== '' && row.value !== '');
}

export interface BreadcrumbCrumb {
  id: string;
  name: string;
  url: string;
}

/** Category breadcrumb, ordered broadest to narrowest. */
export function extractBreadcrumb(cacheObj: Record<string, unknown>): BreadcrumbCrumb[] {
  const catKey = Object.keys(cacheObj).find((k) => /^pdpCategory\d+$/.test(k));
  if (!catKey) return [];
  const cat = objectAt(cacheObj, catKey);
  if (!cat || !Array.isArray(cat.detail)) return [];
  const crumbs: BreadcrumbCrumb[] = [];
  for (const ref of cat.detail) {
    const detail = resolveRef(ref, cacheObj);
    if (!detail || typeof detail !== 'object') continue;
    const d = detail as Record<string, unknown>;
    const name = str(d.name);
    const url = str(d.breadcrumbURL);
    if (!name || !url) continue;
    crumbs.push({ id: str(d.id), name, url });
  }
  return crumbs;
}

export interface MediaItem {
  type: string;
  url: string;
  thumbnail: string;
  videoUrl: string;
}

/** Full media gallery from the page cache components. */
export function extractMedia(cacheObj: Record<string, unknown>): MediaItem[] {
  const prefix = findPdpMainInfoPrefix(cacheObj);
  if (!prefix) return [];
  return collectIndexedList(cacheObj, prefix, 'media')
    .map((m) => ({
      type: str(m.type) || 'image',
      url: str(m.URLOriginal) || str(m.URLMaxRes) || str(m.URLThumbnail),
      thumbnail: str(m.URLThumbnail),
      videoUrl: str(m.videoUrl),
    }))
    .filter((m) => m.url !== '' || m.videoUrl !== '');
}

export interface CampaignInfo {
  campaignId: string;
  campaignName: string;
  thematicName: string;
  discountPercentage: number;
  originalPrice: number;
  discountedPrice: number;
  stock: number;
  originalStock: number;
  stockSoldPercentage: number;
  startDate: string;
  endDate: string;
  isActive: boolean;
  cashbackPercentage: number;
}

/** The running campaign component, or null when no campaign is live. */
export function extractCampaign(cacheObj: Record<string, unknown>): CampaignInfo | null {
  const prefix = findPdpMainInfoPrefix(cacheObj);
  if (!prefix) return null;
  const campaign = findInComponents(cacheObj, prefix, 'campaign');
  if (!campaign) return null;
  const campaignId = str(campaign.campaignID);
  if (!campaignId || campaignId === '0') return null;
  const thematic = findInComponents(cacheObj, prefix, 'thematicCampaign');
  const cashback = findInComponents(cacheObj, prefix, 'isCashback');
  return {
    campaignId,
    campaignName: str(campaign.campaignTypeName),
    thematicName: thematic ? str(thematic.campaignName) : '',
    discountPercentage: num(campaign.percentageAmount),
    originalPrice: num(campaign.originalPrice),
    discountedPrice: num(campaign.discountedPrice),
    stock: num(campaign.stock),
    originalStock: num(campaign.originalStock),
    stockSoldPercentage: num(campaign.stockSoldPercentage),
    startDate: str(campaign.startDate),
    endDate: str(campaign.endDate),
    isActive: campaign.isActive === true,
    cashbackPercentage: cashback ? num(cashback.percentage) : 0,
  };
}
