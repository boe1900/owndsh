import { createFileRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import { AuthLayout } from '@/auth/auth-layout';
import { Button } from '@/components/ui/button';

export const Route = createFileRoute('/authorized')({ component: AuthorizedPage });

function AuthorizedPage() {
  useEffect(() => { window.location.assign('owndsh://open'); }, []);
  return (
    <AuthLayout>
      <h1 className="text-center text-2xl font-semibold">网页授权已完成</h1>
      <p className="mt-4 text-center text-sm leading-6 text-muted-foreground">OwnDsh 正在完成登录，请返回应用查看结果。</p>
      <Button size="lg" className="mt-8 w-full" render={<a href="owndsh://open" />}>
        打开 OwnDsh
      </Button>
      <p className="mt-5 text-center text-xs leading-5 text-muted-foreground">若未自动打开，请手动切回应用。你可以关闭此页面。</p>
    </AuthLayout>
  );
}
