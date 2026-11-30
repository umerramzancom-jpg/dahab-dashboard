import { loadProject, requireUser } from '@/lib/load';
import { signedLogoUrls } from '@/lib/logo';
import { siteName } from '@/lib/project';
import { ProjectProvider } from '@/components/project-context';
import { Shell } from '@/components/shell';

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { project } = await loadProject(projectId);   // 404s unless the project exists and belongs to the signed-in user
  const { supabase, user } = await requireUser();
  const [{ data: profile }, { data: projects }, logos] = await Promise.all([
    supabase.from('profiles').select('full_name').eq('id', user.id).maybeSingle(),
    supabase.from('projects').select('id,name').order('created_at'),
    signedLogoUrls(supabase, [project.logo_path]),
  ]);
  return (
    <ProjectProvider project={project}>
      <Shell userName={profile?.full_name || user.email || 'Account'} projects={projects ?? []}
        project={{ id: project.id, name: project.name, logoUrl: project.logo_path ? logos[project.logo_path] ?? null : null, siteHost: siteName(project.website_url) }}>
        {children}
      </Shell>
    </ProjectProvider>
  );
}
