// The sandbox that built this project had no @types/react (npm installs were blocked). These shims keep tsc able to
// check the app's own types. With `npm install`, delete this file and add @types/react + @types/react-dom.
declare module 'react' {
  export type ReactNode = any;
  export function useState<T = any>(i?: T | (() => T)): [T, (v: T | ((p: T) => T)) => void];
  export function useEffect(f: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useRef<T = any>(i?: T | null): { current: T };
  export function useMemo<T>(f: () => T, deps: readonly unknown[]): T;
  export function useCallback<T>(f: T, deps: readonly unknown[]): T;
  export function useContext<T>(c: Context<T>): T;
  export interface Context<T> { Provider: any; _t?: T }
  export const Suspense: any;
  export function lazy<T>(f: () => Promise<{ default: T }>): T;
  export function createContext<T>(d: T): Context<T>;
}
declare module 'react-dom/client' { export function createRoot(el: Element): { render(n: any): void }; }
declare module 'react/jsx-runtime' { export const jsx: any, jsxs: any, Fragment: any; }
declare module '*.css' { const x: string; export default x; }
declare namespace JSX { interface IntrinsicElements { [k: string]: any } interface ElementChildrenAttribute { children: {} } type Element = any }
