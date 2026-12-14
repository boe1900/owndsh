import type { ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

export function ConfirmDialog({
  title,
  description,
  detail,
  confirmLabel = '确认',
  pendingLabel = '处理中',
  confirmVariant = 'destructive',
  cancelAutoFocus = false,
  saving = false,
  error,
  onClose,
  onConfirm
}: {
  title: string;
  description: ReactNode;
  detail?: ReactNode;
  confirmLabel?: string;
  pendingLabel?: string;
  confirmVariant?: 'destructive' | 'default';
  cancelAutoFocus?: boolean;
  saving?: boolean;
  error?: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-lg font-semibold">{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
          {detail ? (
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">{detail}</p>
          ) : null}
        </AlertDialogHeader>
        {error ? (
          <div className="px-6 pb-5">
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose
            render={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                autoFocus={cancelAutoFocus}
                disabled={saving}
              />
            }
          >
            取消
          </AlertDialogClose>
          <Button
            type="button"
            variant={confirmVariant}
            size="sm"
            disabled={saving}
            onClick={onConfirm}
          >
            {saving ? pendingLabel : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
