import { useCallback, useEffect, useState } from 'react';
import type { PomodoroAlertAction, PomodoroAlertPayload } from '@quota/shared';
import { PomodoroAlertCard } from './PomodoroAlertCard';

export function PomodoroAlertWindowView() {
  const [alert, setAlert] = useState<PomodoroAlertPayload | null>(null);

  useEffect(() => {
    const bridge = window.desktopApi;
    if (!bridge?.isElectron) return;

    void bridge
      .getPendingPomodoroAlert?.()
      .then((initial) => {
        if (initial) setAlert(initial);
      })
      .catch(() => {});

    const unsub = bridge.onPomodoroAlertData?.((incoming) => {
      if (incoming) setAlert(incoming);
    });
    return () => {
      unsub?.();
    };
  }, []);

  const handleAction = useCallback(
    (action: PomodoroAlertAction) => {
      const bridge = window.desktopApi;
      if (bridge?.sendPomodoroAlertAction) {
        void bridge
          .sendPomodoroAlertAction(action, alert?.id ?? '')
          .catch(() => {});
        return;
      }
      window.close();
    },
    [alert?.id],
  );

  if (!alert) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#11141c] text-[13px] text-[#98a2b3]">
        正在加载提醒…
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#11141c]">
      <PomodoroAlertCard alert={alert} standalone onAction={handleAction} />
    </div>
  );
}
