'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { canActOnAnyDepartment } from '@/lib/access-control';

type OwnDepartment = { name: string; department_code: string };

// True for a User: the server shows it only its own department, so the department filter is fixed.
export function useIsDepartmentLocked() {
  const { data: session } = useSession();
  return Boolean(session?.user) && !canActOnAnyDepartment(session?.user?.role);
}

// The signed-in user's department, used as the default list filter. Admins get null: they see every department.
export function useDefaultDepartment(): OwnDepartment | null {
  const { data: session } = useSession();
  const departmentId = session?.user?.departmentId ?? null;
  const isAdmin = session?.user?.role === 'Admin';
  const [department, setDepartment] = useState<OwnDepartment | null>(null);

  useEffect(() => {
    if (isAdmin || !departmentId) return;
    let cancelled = false;
    fetch('/api/departments')
      .then((response) => response.json())
      .then((payload) => {
        const found = (payload.data || []).find((item: { id: number }) => item.id === departmentId);
        if (!cancelled && found) setDepartment({ name: found.name || found.department_code, department_code: found.department_code });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [departmentId, isAdmin]);

  return isAdmin ? null : department;
}
