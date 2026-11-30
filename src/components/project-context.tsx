'use client';
import { createContext, useContext, useMemo } from 'react';
import type { Project } from '@/lib/project';

interface Ctx { project: Project; /** project-scoped path: href('/campaigns') -> /p/<id>/campaigns */ href: (path: string) => string }
const C = createContext<Ctx | null>(null);
export function ProjectProvider({ project, children }: { project: Project; children: React.ReactNode }) {
  const value = useMemo<Ctx>(() => ({ project, href: (path) => `/p/${project.id}${path.startsWith('/') ? path : `/${path}`}` }), [project]);
  return <C.Provider value={value}>{children}</C.Provider>;
}
export function useProject(): Ctx {
  const c = useContext(C);
  if (!c) throw new Error('useProject must be used inside a project page');
  return c;
}
