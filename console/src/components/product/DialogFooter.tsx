import type { ReactNode } from 'react';
import { DialogFooter as CossDialogFooter } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export function DialogFooter({
  children,
  className,
  sticky = false
}: {
  children: ReactNode;
  className?: string;
  sticky?: boolean;
}) {
  return (
    <CossDialogFooter
      className={cn(
        'flex-row justify-end px-5 py-3.5',
        sticky && 'sticky bottom-0 z-10 -mx-5 -mb-5',
        className
      )}
    >
      {children}
    </CossDialogFooter>
  );
}
