import { createContext, useContext } from 'react';
export interface Me { user: { id: string; email: string; name: string; is_platform_admin: boolean }; tenant: any; role: string; permissions: string[]; customer_id: string | null; tenants: any[]; }
export const MeCtx = createContext<{ me: Me; refresh: () => Promise<void>; logout: () => void } | null>(null);
export const useMe = () => useContext(MeCtx)!;
export const useCan = () => { const { me } = useMe(); const s = new Set(me.permissions); return (p: string) => s.has(p); };
export const nav = (to: string) => { location.hash = '#' + to; };
