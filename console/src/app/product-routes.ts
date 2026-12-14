import { Activity, BarChart3, Boxes, CircleUserRound, Puzzle, ServerCog, ShieldCheck, Sparkles, Users, type LucideIcon } from 'lucide-react';
import type { AuthBuiltInRole } from '@/api/generated/types.gen';

type ProductRouteDefinition = {
  to: '/' | '/access' | '/plugins' | '/skills' | '/mcp' | '/members' | '/activity' | '/usage';
  label: string;
  icon: LucideIcon;
  allowedRoles: readonly AuthBuiltInRole[];
};

export const PRODUCT_ROUTES = [
  { to: '/', label: '模型', icon: Boxes, allowedRoles: ['enterprise_admin', 'model_admin'] },
  { to: '/access', label: '访问策略', icon: ShieldCheck, allowedRoles: ['enterprise_admin', 'model_admin'] },
  { to: '/plugins', label: '插件', icon: Puzzle, allowedRoles: ['enterprise_admin', 'plugin_admin'] },
  { to: '/skills', label: '技能', icon: Sparkles, allowedRoles: ['enterprise_admin', 'plugin_admin'] },
  { to: '/mcp', label: 'MCP', icon: ServerCog, allowedRoles: ['enterprise_admin', 'plugin_admin'] },
  { to: '/members', label: '成员', icon: Users, allowedRoles: ['enterprise_admin'] },
  { to: '/activity', label: '活动记录', icon: Activity, allowedRoles: ['enterprise_admin', 'model_admin', 'auditor'] },
  { to: '/usage', label: '用量', icon: BarChart3, allowedRoles: ['enterprise_admin', 'model_admin', 'plugin_admin', 'auditor', 'employee'] }
] as const satisfies readonly ProductRouteDefinition[];

export const ACCOUNT_ROUTE = { to: '/account', label: '用户中心', icon: CircleUserRound } as const;
export const CONSOLE_ROUTES = [...PRODUCT_ROUTES, ACCOUNT_ROUTE] as const;

export type ProductRoute = (typeof CONSOLE_ROUTES)[number]['to'];

export function isProductRoute(pathname: string): pathname is ProductRoute {
  return CONSOLE_ROUTES.some((route) => route.to === pathname);
}

export function isAccountRoute(pathname: string) {
  return pathname === ACCOUNT_ROUTE.to || pathname === `${ACCOUNT_ROUTE.to}/security`;
}

export function productRoutesFor(roles: readonly AuthBuiltInRole[]) {
  return PRODUCT_ROUTES.filter((route) => route.allowedRoles.some((role) => roles.includes(role)));
}
