/**
 * Dispatcher map view (/dispatcher/map).
 *
 * DISP-007 (Intent 003, Unit 005): the dispatcher's read-only
 * map surface. A MapLibre canvas centered on the dispatcher's
 * city, showing every in-scope ticket as a circle pin colored
 * by status. Clicking a pin opens a side panel with the ticket
 * summary + a "View ticket" link to
 * `/dispatcher/tickets/[id]`.
 *
 * Layout (3-region desktop work surface, 1440x900):
 *   - Top bar: brand + ward · department badge, dedup pill,
 *     map pill (active here), language toggle, theme toggle.
 *   - Left rail: status filter (All / Submitted / Routed /
 *     In progress) + pin color legend + last-fetched timestamp.
 *   - Center: DispatcherMap (fill-parent).
 *   - Right side panel: opens when a pin is clicked;
 *     absolutely-positioned over the map's right edge.
 *
 * 30 s polling on the pin set, matching the queue cadence.
 *
 * Out of scope (v1): heatmap, time-slider, real-time updates.
 */

'use client';

import {
  Component,
  type ComponentType,
  type ErrorInfo,
  lazy,
  type LazyExoticComponent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { t, type Language } from '@/lib/i18n/keys';
import { nowMs } from '@/lib/format/clock';
import { errorFields, logger } from '@/lib/platform/logger';
import type {
  DispatcherMapProps,
  MapPin,
  MapStatus,
} from '@/components/DispatcherMap';
import { useLanguage } from '@/components/useLanguage';
import { MAP_STATUS_COLORS } from '@/lib/ui/map-colors';
import { StatusPill } from '@/components/ui/StatusPill';
import { FilterChipGroup } from '@/components/ui/FilterChipGroup';
import { SkeletonBlock, SkeletonStatus } from '@/components/ui/Skeleton';
import { ErrorState } from '@/components/ui/ErrorState';
import { Button } from '@/components/ui/Button';
import { ICONS } from '@/lib/ui/icon-map';
import { getLanguageSnapshot } from '@/lib/i18n/language-store';
import { useSession } from '@/components/SessionProvider';
import { useWardBoundaries } from '@/components/useWardBoundaries';

// MapLibre is browser-only; load the page's map component on
// the client only. The page's own state (auth gate, filters,
// side panel) renders server-side; the map is the
// dynamic-imported piece.
//
// The loading state is the SKELETON, not a spinner and not a bare
// ellipsis: a dispatcher staring at a lone "…" had no way to tell a
// loading map from a broken one.
//
// The import is owned by `MapLoadBoundary` rather than by
// `next/dynamic`, because `next/dynamic` in Next 14 has no `error`
// option (only `loading`, `loader`, `ssr`, `webpack`, `suspense`)
// and the app has no `error.tsx` boundary — a failed chunk import
// would throw straight through and blank the page. See
// `MapLoadBoundary` for the details.

const POLL_INTERVAL_MS = 30_000;

// Center the map on DHAKA_CENTER; the citizen-side map and the
// dispatcher map both anchor here. (The Dhaka District polygon
// is small enough that this zoom shows all in-scope pins.)
const DHAKA_CENTER = { lat: 23.789, lng: 90.4075 };

type MapFilter = 'all' | MapStatus;

interface QueueDedupBadgeResponse {
  flags?: Array<unknown>;
}

interface PinsResponse {
  pins?: MapPin[];
}

export default function DispatcherMapPage() {
  const { lang } = useLanguage();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  // The shared session — one request for the whole page.
  const { authenticated, session } = useSession();
  const [pins, setPins] = useState<MapPin[]>([]);
  const [filter, setFilter] = useState<MapFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastFetchAt, setLastFetchAt] = useState<string | null>(null);
  const [selectedPin, setSelectedPin] = useState<MapPin | null>(null);
  const [dedupPendingCount, setDedupPendingCount] = useState<number>(0);
  const previousIdsRef = useRef<Set<string>>(new Set());

  /**
   * The city's ward boundaries, for the map's ward mosaic.
   *
   * A dispatcher triaging pins needs to see WHICH WARD each pin
   * falls in — "reassign this to Ward 19" is meaningless without
   * the ward sections on screen. The session carries `cityId` (not
   * a slug), and the geojson endpoint resolves either.
   *
   * The fetch resolves AFTER the map's `load` event, so the map's
   * ward layers are created empty and filled in when the data
   * lands. A failure here is not fatal — the map still works, it
   * just has no ward mosaic.
   */
  const { wards } = useWardBoundaries(session?.cityId);

  /**
   * The dispatcher's scope, in words.
   *
   * A dispatcher bound to a single ward sees that ward's name; a
   * city-wide dispatcher sees no ward at all, and saying so is
   * better than implying a scope they do not have. The department
   * is the second boundary — a streetlight dispatcher must not be
   * shown tickets that belong to another department.
   *
   * Each part is optional. A session with no ward and no department
   * is a city-wide dispatcher, and the label says exactly that
   * rather than rendering a lone separator.
   */
  const scopeLabel = useMemo(() => {
    const parts: string[] = [];
    const ward = lang === 'bn' ? session?.wardNameBn : session?.wardName;
    const department =
      lang === 'bn' ? session?.departmentNameBn : session?.departmentName;
    if (ward) parts.push(ward);
    if (department) parts.push(department);
    if (parts.length === 0) {
      return t('dispatcher.map.scope.city_wide', null, lang);
    }
    return parts.join(' · ');
  }, [session?.wardName, session?.wardNameBn, session?.departmentName, session?.departmentNameBn, lang]);

  useEffect(() => {
    function syncLang() {
    }
    syncLang();
    window.addEventListener('storage', syncLang);
    window.addEventListener('focus', syncLang);
    const id = window.setInterval(syncLang, 1000);
    return () => {
      window.removeEventListener('storage', syncLang);
      window.removeEventListener('focus', syncLang);
      window.clearInterval(id);
    };
  }, []);

  const fetchPins = useCallback(async () => {
    try {
      const statusQs = filter === 'all' ? '' : `status=${filter}`;
      const url =
        '/api/v1/dispatcher/map/tickets' + (statusQs ? `?${statusQs}` : '');
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        setError('dispatcher.map.error');
        setLoading(false);
        return;
      }
      const data = (await res.json()) as PinsResponse;
      const items = data.pins ?? [];
      setPins(items);
      setLastFetchAt(new Date().toISOString());
      setError(null);
      setLoading(false);
      previousIdsRef.current = new Set(items.map((it) => it.id));
      // If the currently-selected pin is no longer in the set
      // (status changed), clear the side panel.
      if (selectedPinRef.current && !items.some((p) => p.id === selectedPinRef.current!.id)) {
        setSelectedPin(null);
      }
    } catch {
      setError('dispatcher.map.error');
      setLoading(false);
    }
  }, [filter]);

  // Mirror `selectedPin` in a ref so the polling callback can
  // read the latest value without re-binding the interval.
  const selectedPinRef = useRef(selectedPin);
  selectedPinRef.current = selectedPin;

  // Auth check — reads the shared session.
  useEffect(() => {
    if (authenticated === null) return; // still loading
    setSignedIn(authenticated);
  }, [authenticated]);

  // Polling
  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    let timer: number | null = null;
    void fetchPins();
    timer = window.setInterval(() => {
      if (!cancelled) void fetchPins();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [signedIn, fetchPins]);

  // Dedup-pending badge (mirrors the queue page).
  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    let timer: number | null = null;
    async function fetchCount() {
      try {
        const res = await fetch('/api/v1/dispatcher/dedup-flags?limit=100', {
          credentials: 'include',
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as QueueDedupBadgeResponse;
        if (cancelled) return;
        setDedupPendingCount(data.flags?.length ?? 0);
      } catch {
        // silently fall back to 0
      }
    }
    void fetchCount();
    timer = window.setInterval(() => {
      if (!cancelled) void fetchCount();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [signedIn]);

  const visiblePins = useMemo(() => {
    if (filter === 'all') return pins;
    return pins.filter((p) => p.status === filter);
  }, [pins, filter]);

  if (signedIn === false) {
    return (
      <div
        style={{
          minHeight: '100%',
          background: 'var(--color-surface-page)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 'var(--space-7) var(--space-5)',
        }}
      >
        <div style={{ maxWidth: 480, textAlign: 'center' }}>
          <p
            lang={lang}
            style={{
              fontSize: 'var(--text-body-lg)',
              color: 'var(--color-ink-secondary)',
              margin: '0 0 var(--space-5)',
            }}
          >
            {t('dispatcher.queue.signin_required', null, lang)}
          </p>
          <Link
            href="/login"
            style={{
              display: 'inline-block',
              padding: 'var(--space-3) var(--space-5)',
              background: 'var(--color-primary)',
              color: 'var(--color-on-primary)',
              borderRadius: 'var(--radius-md)',
              textDecoration: 'none',
              fontWeight: 'var(--weight-semibold)',
            }}
          >
            {t('login.cta.submit', null, lang)}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: '100%',
        background: 'var(--color-surface-page)',
        display: 'flex',
        flexDirection: 'column',
      }}
      data-testid="dispatcher-map-page"
    >
      {/* Sub-header: scope tag + role nav. Brand, lang, theme,
          user menu are rendered by the global AppHeader (AppShell). */}
      <div
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: 'var(--space-2) var(--space-5)',
          background: 'var(--color-surface-card)',
          borderBottom: '1px solid var(--color-border)',
          gap: 'var(--space-3)',
        }}
      >
        {/*
          The dispatcher's SCOPE, read from the session.

          This used to be the literal string "· Dispatcher · ward_14 ·
          dept_streetlight" — a hard-coded ward id and department id
          baked into the markup. It was wrong for every dispatcher
          except one: it named a ward the reader might not hold, and
          it named raw database ids rather than the ward and
          department NAMES the reader knows. The scope is the
          dispatcher's authorisation boundary, so it must be the
          session's, not a constant.
        */}
        <span
          className="dispatcher-brand-scope"
          lang={lang}
          data-testid="dispatcher-map-scope"
          style={{
            fontSize: 'var(--text-body-sm)',
            color: 'var(--color-ink-secondary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {scopeLabel}
        </span>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-3)',
            flexShrink: 0,
          }}
        >
          <Link
            href="/dispatcher"
            lang={lang}
            data-testid="dispatcher-queue-link"
            style={{
              fontSize: 'var(--text-body-sm)',
              color: 'var(--color-ink-secondary)',
              textDecoration: 'none',
              fontWeight: 'var(--weight-semibold)',
              padding: 'var(--space-1) var(--space-3)',
              borderRadius: 'var(--radius-pill)',
              border: '1px solid var(--color-border)',
            }}
          >
            {t('dispatcher.queue.title', null, lang)}
          </Link>
          <Link
            href="/dispatcher/dedup"
            lang={lang}
            data-testid="dispatcher-dedup-link"
            style={{
              fontSize: 'var(--text-body-sm)',
              color: 'var(--color-ink-secondary)',
              textDecoration: 'none',
              fontWeight: 'var(--weight-semibold)',
              padding: 'var(--space-1) var(--space-3)',
              borderRadius: 'var(--radius-pill)',
              border: '1px solid var(--color-border)',
              background:
                dedupPendingCount > 0
                  ? 'var(--color-warning-soft)'
                  : 'transparent',
            }}
          >
            {t(
              'dispatcher.dedup.link',
              { n: dedupPendingCount },
              lang,
            )}
          </Link>
          <Link
            href="/dispatcher/map"
            lang={lang}
            data-testid="dispatcher-map-link"
            aria-current="page"
            style={{
              fontSize: 'var(--text-body-sm)',
              color: 'var(--color-on-primary)',
              textDecoration: 'none',
              fontWeight: 'var(--weight-semibold)',
              padding: 'var(--space-1) var(--space-3)',
              borderRadius: 'var(--radius-pill)',
              background: 'var(--color-primary)',
            }}
          >
            {t('dispatcher.map.cta', null, lang)}
          </Link>
        </div>
      </div>

      {/* Two-region content: filter rail + map */}
      <div
        className="dispatcher-grid"
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: '240px 1fr',
          minHeight: 0,
        }}
      >
        {/* Filter rail */}
        <aside
          style={{
            background: 'var(--color-surface-card)',
            borderRight: '1px solid var(--color-border)',
            padding: 'var(--space-5)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-4)',
            overflowY: 'auto',
          }}
        >
          <div>
            <h2
              lang={lang}
              style={{
                fontSize: 'var(--text-body-sm)',
                fontWeight: 'var(--weight-bold)',
                color: 'var(--color-ink-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                margin: '0 0 var(--space-3)',
              }}
            >
              {t('dispatcher.queue.filter.heading', null, lang)}
            </h2>
            {/*
              The shared `FilterChipGroup`, laid out as a vertical
              stack because this is a LEFT RAIL. The hand-rolled
              `FilterRow` buttons were four separate tab stops with
              no arrow-key navigation; the chip group is one tab
              stop with roving focus, which is the keyboard model
              a filter list should have.
            */}
            <FilterChipGroup
              options={(
                [
                  ['all', 'dispatcher.queue.filter.all'],
                  ['submitted', 'dispatcher.queue.filter.submitted'],
                  ['routed', 'dispatcher.queue.filter.routed'],
                  ['in_progress', 'status.in_progress'],
                ] as Array<[MapFilter, string]>
              ).map(([f, key]) => ({
                value: f,
                label: t(key, null, lang),
                testId: `dispatcher-map-filter-${f}`,
              }))}
              value={filter}
              onChange={setFilter}
              ariaLabel={t('dispatcher.queue.filter.heading', null, lang)}
              lang={lang}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: 'var(--space-1)',
                width: '100%',
              }}
            />
          </div>

          <div>
            <h2
              lang={lang}
              style={{
                fontSize: 'var(--text-body-sm)',
                fontWeight: 'var(--weight-bold)',
                color: 'var(--color-ink-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                margin: '0 0 var(--space-3)',
              }}
            >
              {t('dispatcher.map.legend.title', null, lang)}
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <LegendRow color={MAP_STATUS_COLORS.submitted} label={t('dispatcher.map.legend.submitted', null, lang)} />
              <LegendRow color={MAP_STATUS_COLORS.routed} label={t('dispatcher.map.legend.routed', null, lang)} />
              <LegendRow color={MAP_STATUS_COLORS.in_progress} label={t('dispatcher.map.legend.in_progress', null, lang)} />
            </div>
          </div>

          <div
            style={{
              marginTop: 'auto',
              paddingTop: 'var(--space-5)',
              borderTop: '1px solid var(--color-border)',
              fontSize: 'var(--text-caption)',
              color: 'var(--color-ink-tertiary)',
            }}
          >
            {lastFetchAt && (
              <span lang={lang}>
                {lang === 'bn' ? 'সর্বশেষ:' : 'Last:'} {formatAge(lastFetchAt, lang)}
              </span>
            )}
          </div>
        </aside>

        {/* Map canvas + side panel */}
        <main
          style={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            padding: 'var(--space-4)',
            gap: 'var(--space-3)',
          }}
        >
          <div>
            <h1
              lang={lang}
              style={{
                fontSize: 'var(--text-h1)',
                fontWeight: 'var(--weight-bold)',
                color: 'var(--color-ink)',
                margin: '0 0 var(--space-1)',
              }}
            >
              {t('dispatcher.map.title', null, lang)}
            </h1>
            <p
              lang={lang}
              style={{
                fontSize: 'var(--text-body-sm)',
                color: 'var(--color-ink-secondary)',
                margin: 0,
              }}
            >
              {t('dispatcher.map.subtitle', null, lang)}
            </p>
          </div>

          <div
            style={{
              position: 'relative',
              flex: 1,
              minHeight: 480,
              borderRadius: 'var(--radius-md)',
              overflow: 'hidden',
              border: '1px solid var(--color-border)',
              background: 'var(--color-surface-card)',
            }}
          >
            {error ? (
              /*
                The PIN FETCH failed. The map itself is fine — the
                data behind it is not — so this is the shared
                `ErrorState` with a retry that re-runs the fetch,
                not a bare red sentence in the middle of an
                otherwise empty canvas.
              */
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--color-surface-card)',
                }}
              >
                <ErrorState
                  lang={lang}
                  data-testid="dispatcher-map-fetch-error"
                  icon={<ICONS.statusWarning.icon size={28} weight={ICONS.statusWarning.weight} />}
                  title={t('dispatcher.map.load_failed.title', null, lang)}
                  description={t('dispatcher.map.load_failed.body', null, lang)}
                  action={
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void fetchPins()}
                      data-testid="dispatcher-map-fetch-retry"
                    >
                      {t('ui.action.retry', null, lang)}
                    </Button>
                  }
                />
              </div>
            ) : loading ? (
              <MapSkeleton />
            ) : visiblePins.length === 0 ? (
              <MapEmpty lang={lang} />
            ) : (
              /*
                The map's own chunk is behind an error boundary: if
                the dynamic import fails, the boundary renders the
                error state instead of the failure blanking the page.
              */
              <MapLoadBoundary
                lang={lang}
                mapProps={{
                  pins: visiblePins,
                  center: DHAKA_CENTER,
                  onPinClick: (pin) => setSelectedPin(pin),
                  selectedPinId: selectedPin?.id ?? null,
                  wardBoundaries: wards,
                }}
              />
            )}

            {selectedPin && !error && (
              <SidePanel
                pin={selectedPin}
                lang={lang}
                onClose={() => setSelectedPin(null)}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function LegendRow({ color, label }: { color: string; label: string }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 'var(--space-2)',
        fontSize: 'var(--text-body-sm)',
        color: 'var(--color-ink)',
      }}
    >
      <span
        aria-hidden
        style={{
          width: 12,
          height: 12,
          borderRadius: '50%',
          background: color,
          border: '2px solid #fff',
          boxShadow: '0 0 0 1px var(--color-border)',
          flexShrink: 0,
        }}
      />
      {label}
    </div>
  );
}

function SidePanel({
  pin,
  lang,
  onClose,
}: {
  pin: MapPin;
  lang: Language;
  onClose: () => void;
}) {
  return (
    <aside
      data-testid="dispatcher-map-side-panel"
      lang={lang}
      style={{
        position: 'absolute',
        top: 'var(--space-3)',
        right: 'var(--space-3)',
        width: 320,
        maxHeight: 'calc(100% - var(--space-5))',
        background: 'var(--color-surface-card)',
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: 'var(--shadow-popover)',
        padding: 'var(--space-4)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
        overflowY: 'auto',
        zIndex: 5,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 'var(--space-2)',
        }}
      >
        <h2
          style={{
            fontSize: 'var(--text-body-lg)',
            fontWeight: 'var(--weight-semibold)',
            color: 'var(--color-ink)',
            margin: 0,
          }}
        >
          {t('dispatcher.map.side.title', null, lang)}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close side panel"
          data-testid="dispatcher-map-side-close"
          style={{
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--color-ink-secondary)',
            fontSize: 18,
            lineHeight: 1,
            padding: 'var(--space-1)',
          }}
        >
          ×
        </button>
      </div>

      <dl
        style={{
          margin: 0,
          display: 'grid',
          gridTemplateColumns: 'auto 1fr',
          rowGap: 'var(--space-2)',
          columnGap: 'var(--space-3)',
          fontSize: 'var(--text-body-sm)',
        }}
      >
        <dt
          style={{
            color: 'var(--color-ink-tertiary)',
          }}
        >
          {t('dispatcher.detail.field.category', null, lang)}
        </dt>
        <dd
          style={{
            margin: 0,
            color: 'var(--color-ink)',
            fontWeight: 'var(--weight-semibold)',
          }}
        >
          {pin.categoryNameBn || pin.categoryName || pin.categoryId}
        </dd>

        <dt
          style={{
            color: 'var(--color-ink-tertiary)',
          }}
        >
          {t('dispatcher.detail.field.ward', null, lang)}
        </dt>
        <dd
          style={{
            margin: 0,
            color: 'var(--color-ink)',
          }}
        >
          {pin.wardNameBn || pin.wardName || pin.wardId}
        </dd>

        <dt
          style={{
            color: 'var(--color-ink-tertiary)',
          }}
        >
          {t('status.heading', null, lang)}
        </dt>
        <dd
          style={{
            margin: 0,
          }}
        >
          {/*
            The shared `StatusPill`, not a local copy. The local copy
            had the right colours but no ICON, so the status was
            carried by colour and a word alone — and it was a fifth
            private status map, free to drift from the three that
            already existed.
          */}
          <StatusPill status={pin.status} lang={lang} />
        </dd>

        <dt
          style={{
            color: 'var(--color-ink-tertiary)',
          }}
        >
          {t('dispatcher.detail.field.created', null, lang)}
        </dt>
        <dd
          style={{
            margin: 0,
            color: 'var(--color-ink)',
          }}
        >
          {formatAge(pin.createdAt, lang)}
        </dd>

        <dt
          style={{
            color: 'var(--color-ink-tertiary)',
          }}
        >
          {t('dispatcher.detail.field.location', null, lang)}
        </dt>
        <dd
          style={{
            margin: 0,
            color: 'var(--color-ink-secondary)',
            fontSize: 12,
          }}
        >
          {pin.lat.toFixed(4)}, {pin.lng.toFixed(4)}
        </dd>
      </dl>

      <Link
        href={`/dispatcher/tickets/${pin.id}`}
        data-testid="dispatcher-map-side-view"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 'var(--space-3) var(--space-4)',
          background: 'var(--color-primary)',
          color: 'var(--color-on-primary)',
          borderRadius: 'var(--radius-md)',
          textDecoration: 'none',
          fontWeight: 'var(--weight-semibold)',
          fontSize: 'var(--text-body-sm)',
        }}
      >
        {t('dispatcher.map.side.view', null, lang)} →
      </Link>
    </aside>
  );
}

/**
 * The map's LOADING state.
 *
 * This used to render a single centred "…". That is not a skeleton —
 * it reads as a broken surface, and it gave a dispatcher no way to
 * tell "the map is still arriving" from "the map is not coming".
 *
 * It is now built from the shared skeleton primitives
 * (`SkeletonStatus` + `SkeletonBlock`) like every other loading
 * surface in the product, and it is shaped like the thing it
 * stands in for: one large block for the map canvas, a few smaller
 * scattered blocks for the pins that are about to land on it, and a
 * block for the map's own control cluster.
 *
 * The blocks are positioned with percentages so the placeholder
 * keeps its map-like proportions at any container size — the map
 * canvas is fluid (it fills the region's remaining space), so a
 * fixed pixel layout would either leave gaps or overflow.
 */
function MapSkeleton() {
  return (
    /*
      `SkeletonStatus` is the OUTER element and it fills the map
      region (`.dispatcher-map-skeleton` in app/globals.css).

      The order matters. A `role="status"` whose only child is
      absolutely positioned collapses to a zero-height box: it is
      announced, but it has no surface, so hit-testing and
      visibility checks read it as hidden. Making the status element
      the positioned one gives it a real box AND keeps the
      announcement.
    */
    <SkeletonStatus
      lang={getLanguageSnapshot()}
      className="dispatcher-map-skeleton"
      data-testid="dispatcher-map-skeleton"
    >
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
        }}
      >
        {/* The map canvas itself. */}
        <SkeletonBlock
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: 0,
            opacity: 0.55,
          }}
        />

        {/* The ward mosaic — the faint blocks the pins sit on. */}
        {[
          { left: '8%', top: '14%', width: '26%', height: '30%' },
          { left: '38%', top: '10%', width: '22%', height: '34%' },
          { left: '64%', top: '18%', width: '28%', height: '26%' },
          { left: '12%', top: '50%', width: '24%', height: '32%' },
          { left: '40%', top: '50%', width: '30%', height: '28%' },
          { left: '74%', top: '50%', width: '18%', height: '34%' },
        ].map((tile, index) => (
          <SkeletonBlock
            key={index}
            style={{
              position: 'absolute',
              left: tile.left,
              top: tile.top,
              width: tile.width,
              height: tile.height,
              borderRadius: 'var(--radius-sm)',
              opacity: 0.7,
            }}
          />
        ))}

        {/* The pins — small round blocks, the way the real pins draw. */}
        {[
          { left: '22%', top: '28%' },
          { left: '46%', top: '22%' },
          { left: '70%', top: '32%' },
          { left: '30%', top: '62%' },
          { left: '58%', top: '66%' },
        ].map((pin, index) => (
          <SkeletonBlock
            key={index}
            style={{
              position: 'absolute',
              left: pin.left,
              top: pin.top,
              width: 16,
              height: 16,
              borderRadius: '50%',
            }}
          />
        ))}

        {/* The map's own zoom control, top-right. */}
        <div
          style={{
            position: 'absolute',
            top: 'var(--space-3)',
            right: 'var(--space-3)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-1)',
          }}
        >
          <SkeletonBlock style={{ width: 28, height: 28, borderRadius: 'var(--radius-sm)' }} />
          <SkeletonBlock style={{ width: 28, height: 28, borderRadius: 'var(--radius-sm)' }} />
        </div>
      </div>
    </SkeletonStatus>
  );
}

/**
 * The map's LOADING / FAILURE boundary.
 *
 * WHY NOT `next/dynamic`
 * ----------------------
 * `next/dynamic` in Next 14 has no `error` option — only `loading`,
 * `loader`, `ssr`, `webpack`, `suspense` — and this app has no
 * `error.tsx` boundary. A failed chunk import would therefore throw
 * straight through and blank the page. This boundary catches it and
 * renders the shared `ErrorState`: an icon, a heading, a body and a
 * retry.
 *
 * WHY THE LAZY COMPONENT LIVES IN THE STATE
 * ------------------------------------------
 * `React.lazy` CACHES the promise it is given, including a rejected
 * one. A boundary that merely reset its "failed" flag and re-rendered
 * the same lazy component would re-throw the same cached rejection —
 * the retry button would spin forever on a failure it can never
 * recover from.
 *
 * So the lazy component is rebuilt from scratch on every attempt.
 * A NEW `React.lazy` means a NEW `import()` call, and a new
 * `import()` of a chunk that failed to load re-attempts the network
 * fetch — which is exactly what "Try again" must do.
 *
 * `ssr: false` is preserved by rendering nothing on the server: the
 * boundary only creates the lazy component in a browser, and the
 * client-only import is what makes that safe.
 */
class MapLoadBoundary extends Component<
  { lang: Language; mapProps: DispatcherMapProps },
  {
    attempt: number;
    failed: boolean;
    MapComponent: LazyExoticComponent<ComponentType<DispatcherMapProps>> | null;
  }
> {
  state: {
    attempt: number;
    failed: boolean;
    MapComponent: LazyExoticComponent<ComponentType<DispatcherMapProps>> | null;
  } = { attempt: 0, failed: false, MapComponent: null };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Logged rather than swallowed: a chunk-load failure is a
    // deploy/CDN problem, and the stack is the only evidence.
    //
    // ⚠️ This is a CLIENT component, so there is no request id to
    // attach — the request-id middleware stamps the server side, and
    // this failure happens in the browser. The line still carries the
    // component stack, which is the useful half here.
    logger.error('dispatcher.map_chunk_failed', {
      componentStack: info.componentStack ?? null,
      ...errorFields(error),
    });
  }

  componentDidMount(): void {
    this.loadMap();
  }

  /**
   * Build a FRESH lazy component, which re-attempts the chunk fetch.
   */
  private loadMap = (): void => {
    this.setState((prev) => ({
      attempt: prev.attempt + 1,
      failed: false,
      MapComponent: lazy(() =>
        import('@/components/DispatcherMap'),
      ) as LazyExoticComponent<ComponentType<DispatcherMapProps>>,
    }));
  };

  render(): ReactNode {
    if (this.state.failed) {
      return <MapLoadError lang={this.props.lang} onRetry={this.loadMap} />;
    }
    const { MapComponent } = this.state;
    if (!MapComponent) {
      // Nothing to show yet (the server render, and the first client
      // render before the effect runs). The skeleton stands in, so
      // the region never flashes empty.
      return <MapSkeleton />;
    }
    return (
      <Suspense fallback={<MapSkeleton />}>
        <MapComponent {...this.props.mapProps} />
      </Suspense>
    );
  }
}

/**
 * The error surface for a failed map.
 *
 * A designed moment, not a bare message: the shared `ErrorState`
 * gives it an icon, a heading that names the failure and a body that
 * says what to do next.
 */
function MapLoadError({ lang, onRetry }: { lang: Language; onRetry: () => void }) {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--color-surface-card)',
      }}
    >
      <ErrorState
        lang={lang}
        data-testid="dispatcher-map-error"
        icon={<ICONS.statusWarning.icon size={28} weight={ICONS.statusWarning.weight} />}
        title={t('dispatcher.map.load_failed.title', null, lang)}
        description={t('dispatcher.map.load_failed.body', null, lang)}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={onRetry}
            data-testid="dispatcher-map-retry"
          >
            {t('ui.action.retry', null, lang)}
          </Button>
        }
      />
    </div>
  );
}

function MapEmpty({ lang }: { lang: Language }) {
  return (
    <div
      lang={lang}
      data-testid="dispatcher-map-empty"
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexDirection: 'column',
        gap: 'var(--space-3)',
        padding: 'var(--space-7)',
        textAlign: 'center',
      }}
    >
      <p
        style={{
          fontSize: 'var(--text-h3)',
          fontWeight: 'var(--weight-semibold)',
          color: 'var(--color-ink)',
          margin: 0,
        }}
      >
        {t('dispatcher.map.empty', null, lang)}
      </p>
    </div>
  );
}

function formatAge(iso: string, lang: Language): string {
  const ms = nowMs() - new Date(iso).getTime();
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return lang === 'bn' ? 'এইমাত্র' : 'just now';
  }
  if (minutes < 60) {
    return lang === 'bn' ? `${minutes} মিনিট আগে` : `${minutes} min ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return lang === 'bn' ? `${hours} ঘণ্টা আগে` : `${hours} hr ago`;
  }
  const days = Math.floor(hours / 24);
  return lang === 'bn' ? `${days} দিন আগে` : `${days} day ago`;
}
