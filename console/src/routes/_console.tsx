import { createFileRoute, redirect } from '@tanstack/react-router';
import { ConsoleShell } from '@/app/console-shell';
import { isAccountRoute, isProductRoute, productRoutesFor } from '@/app/product-routes';
import { AuthRequiredError, loadConsoleBootstrap } from '@/auth/session';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

export const Route = createFileRoute('/_console')({
  beforeLoad: async ({ location }) => {
    let bootstrap;
    try {
      bootstrap = await loadConsoleBootstrap();
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        throw redirect({ to: '/login', search: { redirect: location.href }, replace: true });
      }
      throw error;
    }
    const routes = productRoutesFor(bootstrap.roles);
    if (!isAccountRoute(location.pathname)
      && (!isProductRoute(location.pathname) || !routes.some((route) => route.to === location.pathname))) {
      throw redirect({ to: routes[0]?.to ?? '/account', replace: true });
    }
    return { bootstrap };
  },
  pendingComponent: () => (
    <main className="flex min-h-[100dvh] items-center justify-center gap-2 bg-background text-sm text-muted-foreground">
      <Spinner />
      <span>正在载入控制台...</span>
    </main>
  ),
  errorComponent: () => (
    <main className="flex min-h-[100dvh] items-center justify-center bg-background p-6 text-foreground">
      <div className="text-center">
        <h1 className="text-xl font-semibold">暂时无法连接企业服务</h1>
        <Button type="button" className="mt-5" onClick={() => window.location.reload()}>
          重试
        </Button>
      </div>
    </main>
  ),
  component: ConsoleShell
});
