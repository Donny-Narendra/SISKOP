import React, { useSyncExternalStore } from 'react';
import { Cloud, HardDrive } from 'lucide-react';
import {
  getDataOrigin,
  getDbEnvironment,
  subscribeDbEnvironment,
  type DataOrigin,
  type DbEnvironment,
} from '../../utils/dataOrigin';

type ScopeElement = 'div' | 'span' | 'tbody' | 'tr' | 'td' | 'section';
type ValueElement = 'span' | 'div' | 'p' | 'strong' | 'dd';

export interface DataOriginScopeProps extends React.HTMLAttributes<HTMLElement> {
  source?: unknown;
  origin?: DataOrigin;
  fallback?: DataOrigin;
  as?: ScopeElement;
  valueOnly?: boolean;
  children?: React.ReactNode;
}

export function DataOriginScope({
  source,
  origin,
  fallback = 'D1_LIVE',
  as = 'div',
  valueOnly = false,
  className,
  children,
  ...rest
}: DataOriginScopeProps) {
  const resolvedOrigin: DataOrigin = origin ?? getDataOrigin(source, fallback);
  const Component = as as React.ElementType;
  const isValueElement = as === 'span' || valueOnly;

  return (
    <Component
      data-origin={resolvedOrigin}
      {...(isValueElement ? { 'data-origin-value': 'true' } : {})}
      className={className}
      {...rest}
    >
      {children}
    </Component>
  );
}

export interface DataOriginValueProps extends React.HTMLAttributes<HTMLElement> {
  source?: unknown;
  origin?: DataOrigin;
  fallback?: DataOrigin;
  as?: ValueElement;
  children?: React.ReactNode;
}

export function DataOriginValue({
  source,
  origin,
  fallback = 'D1_LIVE',
  as = 'span',
  className,
  children,
  ...rest
}: DataOriginValueProps) {
  const hasLocalOrigin = origin !== undefined || source !== undefined;
  const resolvedOrigin: DataOrigin | undefined = hasLocalOrigin
    ? (origin ?? getDataOrigin(source, fallback))
    : undefined;
  const Component = as as React.ElementType;

  return (
    <Component
      data-origin-value="true"
      {...(resolvedOrigin ? { 'data-origin': resolvedOrigin } : {})}
      className={className}
      {...rest}
    >
      {children}
    </Component>
  );
}

export interface DbEnvironmentBadgeProps {
  env?: DbEnvironment;
  className?: string;
}

export function DbEnvironmentBadge({ env, className = '' }: DbEnvironmentBadgeProps) {
  const detectedEnv = useSyncExternalStore(
    subscribeDbEnvironment,
    getDbEnvironment,
    getDbEnvironment
  );
  const resolvedEnv = env ?? detectedEnv;

  if (resolvedEnv === 'D1_REMOTE') {
    return (
      <span
        data-origin-ignore="true"
        data-db-env="D1_REMOTE"
        title="Database Produksi Cloudflare D1 (Remote) — Perubahan berdampak langsung"
        className={`inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-rose-700 whitespace-nowrap print:hidden ${className}`}
      >
        <Cloud className="w-3 h-3 shrink-0" />
        <span>D1 REMOTE</span>
      </span>
    );
  }

  return (
    <span
      data-origin-ignore="true"
      data-db-env="D1_LOCAL"
      title="Database Lokal (127.0.0.1 / .wrangler) — Aman untuk uji coba"
      className={`inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-amber-800 whitespace-nowrap print:hidden ${className}`}
    >
      <HardDrive className="w-3 h-3 shrink-0" />
      <span>D1 LOCAL</span>
    </span>
  );
}

export interface DataOriginLegendProps {
  className?: string;
  compact?: boolean;
}

export function DataOriginLegend({ className = '', compact = false }: DataOriginLegendProps) {
  return (
    <div
      data-origin-ignore="true"
      aria-label="Legenda asal data"
      title="Hijau = D1 Live, Hitam = Cache IndexedDB, Ungu Gelap = Virtual Computed"
      className={`inline-flex items-center ${compact ? 'gap-2 text-[11px]' : 'gap-3 text-xs'} font-medium text-slate-600 bg-white/90 border border-slate-200/90 rounded-full px-2.5 py-1 shadow-xs select-none print:hidden ${className}`}
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          className="inline-block w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: '#047857' }}
        />
        <span style={{ color: '#047857' }}>D1 Live</span>
      </span>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          className="inline-block w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: '#000000' }}
        />
        <span style={{ color: '#000000' }}>Cache</span>
      </span>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span
          className="inline-block w-2 h-2 rounded-full shrink-0"
          style={{ backgroundColor: '#6d28d9' }}
        />
        <span style={{ color: '#6d28d9' }}>Virtual</span>
      </span>
      <span aria-hidden="true" className="h-3.5 w-px bg-slate-200 shrink-0" />
      <DbEnvironmentBadge />
    </div>
  );
}

export default DataOriginScope;
