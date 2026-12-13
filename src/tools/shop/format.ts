import type { SearchUser, ShopBase } from '../../api/types/shop.js';
import { BASE_URL } from '../../browser/config.js';
import { formatCount, truncate } from '../../utils/format.js';

/** "2h", "3 days": Tokopedia reports response time in seconds. */
export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** " [Official Store, Star+]", or nothing for an unbadged shop. */
export function shopBadges(s: {
  is_official_shop?: boolean;
  is_preferred_plus_seller?: boolean;
  is_verified?: boolean;
}): string {
  const badges = [
    s.is_official_shop ? 'Official Store' : '',
    s.is_preferred_plus_seller ? 'Star+' : '',
    s.is_verified ? 'Verified' : '',
  ].filter(Boolean);
  return badges.length ? ` [${badges.join(', ')}]` : '';
}

/** Render a shop profile. `now` is injectable so tests are deterministic. */
export function formatShop(s: ShopBase, now: number = Date.now()): string {
  const username = s.account?.username;
  const lines = [
    `🏪 **${s.name}**${shopBadges(s)}`,
    username ? `👤 @${username}` : '',
    '',
    `📊 **Stats:**`,
    s.rating_star ? `  ⭐ Shop rating: ${s.rating_star.toFixed(2)}` : '',
    s.item_count !== undefined ? `  📦 Products: ${formatCount(s.item_count)}` : '',
    s.follower_count !== undefined ? `  👥 Followers: ${formatCount(s.follower_count)}` : '',
    s.response_rate !== undefined
      ? `  💬 Chat response: ${s.response_rate}%${s.response_time ? ` (within ~${formatDuration(s.response_time)})` : ''}`
      : '',
    s.ctime ? `  📅 Joined: ${new Date(s.ctime * 1000).toISOString().slice(0, 10)}` : '',
    s.last_active_time
      ? `  🕒 Last active: ${formatDuration(Math.max(0, now / 1000 - s.last_active_time))} ago`
      : '',
    s.vacation ? '  🏖 On vacation, so orders may be delayed' : '',
    `  🆔 Shop ID: \`${s.shopid}\``,
  ];
  const desc = s.description?.replace(/\s+/g, ' ').trim();
  if (desc) {
    lines.push('', '📝 **About:**', truncate(desc, 400));
    if (desc.length > 400) lines.push('(About text truncated here.)');
  }
  lines.push(
    '',
    `🔗 ${BASE_URL}/${username ?? `shop/${s.shopid}`}`,
    "💡 Use get_shop_products to browse this shop's listings.",
  );
  // Drop empty rows, but keep the intentional blank separators.
  return lines.filter((l, i) => l !== '' || (i > 0 && lines[i - 1] !== '')).join('\n');
}

export function formatShopResult(u: SearchUser, rank: number): string {
  const location = u.items?.find((i) => i.item_basic?.shop_location)?.item_basic?.shop_location;
  const stats = [
    u.shop_rating ? `⭐ ${u.shop_rating.toFixed(1)}` : '',
    typeof u.follower_count === 'number' ? `👥 ${formatCount(u.follower_count)} followers` : '',
    typeof u.products === 'number' ? `📦 ${formatCount(u.products)} products` : '',
    typeof u.response_rate === 'number'
      ? `💬 ${u.response_rate}% response${u.response_time ? ` (~${formatDuration(u.response_time)})` : ''}`
      : '',
    location ? `📍 ${location}` : '',
  ].filter(Boolean);
  const badges = shopBadges({
    is_official_shop: Boolean(u.is_official_shop),
    is_preferred_plus_seller: Boolean(u.ps_plus),
  });
  return [
    `${rank}. **${u.shopname?.trim() || u.username || `Shop ${u.shopid}`}**${badges}${u.username ? ` · @${u.username}` : ''}`,
    stats.length ? `   ${stats.join(' | ')}` : '',
    `   🆔 Shop ID: \`${u.shopid}\` | 🔗 ${BASE_URL}/${u.username || `shop/${u.shopid}`}`,
  ]
    .filter(Boolean)
    .join('\n');
}
