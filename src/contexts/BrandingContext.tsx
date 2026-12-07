import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {
  DEFAULT_KOPERASI_PROFILE,
  getKoperasiProfile,
  getStoredLocalProfile,
  type KoperasiProfile,
} from '../services/settingsService';

export interface AppBranding {
  app_short_name: string;
  app_full_name: string;
  app_subtitle: string;
  app_version_text: string;
  app_logo_url: string | null;
}

export const DEFAULT_APP_BRANDING: AppBranding = {
  app_short_name: DEFAULT_KOPERASI_PROFILE.app_short_name || 'SISKOP',
  app_full_name:
    DEFAULT_KOPERASI_PROFILE.app_full_name || 'Sistem Informasi Manajemen Koperasi',
  app_subtitle: DEFAULT_KOPERASI_PROFILE.app_subtitle || 'Koperasi Digital Mandiri',
  app_version_text: DEFAULT_KOPERASI_PROFILE.app_version_text || 'SISKOP v1.0.0',
  app_logo_url: DEFAULT_KOPERASI_PROFILE.app_logo_url ?? null,
};

function profileToBranding(profile: Partial<KoperasiProfile> | null | undefined): AppBranding {
  return {
    app_short_name: profile?.app_short_name?.trim() || DEFAULT_APP_BRANDING.app_short_name,
    app_full_name: profile?.app_full_name?.trim() || DEFAULT_APP_BRANDING.app_full_name,
    app_subtitle: profile?.app_subtitle?.trim() || DEFAULT_APP_BRANDING.app_subtitle,
    app_version_text: profile?.app_version_text?.trim() || DEFAULT_APP_BRANDING.app_version_text,
    app_logo_url: profile?.app_logo_url ?? null,
  };
}

interface BrandingContextValue {
  branding: AppBranding;
  loading: boolean;
  refreshBranding: () => Promise<void>;
}

const BrandingContext = createContext<BrandingContextValue | undefined>(undefined);

export function BrandingProvider({ children }: { children: React.ReactNode }) {
  const [branding, setBranding] = useState<AppBranding>(() =>
    profileToBranding(getStoredLocalProfile())
  );
  const [loading, setLoading] = useState<boolean>(true);

  const refreshBranding = useCallback(async () => {
    try {
      const profile = await getKoperasiProfile(true);
      setBranding(profileToBranding(profile));
    } catch {
      // Fallback aman ke localStorage / default
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshBranding();
  }, [refreshBranding]);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    document.title = `${branding.app_short_name} - ${branding.app_full_name}`;

    const existingIcon = document.querySelector<HTMLLinkElement>(
      'link[rel="icon"][data-branding-favicon="true"]'
    );

    if (branding.app_logo_url) {
      if (existingIcon) {
        existingIcon.href = branding.app_logo_url;
      } else {
        const link = document.createElement('link');
        link.rel = 'icon';
        link.setAttribute('data-branding-favicon', 'true');
        link.href = branding.app_logo_url;
        document.head.appendChild(link);
      }
    } else if (existingIcon) {
      existingIcon.remove();
    }
  }, [branding]);

  return (
    <BrandingContext.Provider value={{ branding, loading, refreshBranding }}>
      {children}
    </BrandingContext.Provider>
  );
}

export function useBranding(): BrandingContextValue {
  const ctx = useContext(BrandingContext);
  if (!ctx) {
    return {
      branding: DEFAULT_APP_BRANDING,
      loading: false,
      refreshBranding: async () => {},
    };
  }
  return ctx;
}
