import type { UserRole } from '@prisma/client';

export type PermissionKey =
  | 'sales.create'
  | 'sales.return'
  | 'purchases.manage'
  | 'products.manage'
  | 'inventory.adjust'
  | 'parties.manage'
  | 'expenses.manage'
  | 'cashbook.manage'
  | 'reports.view'
  | 'users.manage'
  | 'settings.manage';

export const PERMISSION_KEYS: readonly PermissionKey[] = [
  'sales.create',
  'sales.return',
  'purchases.manage',
  'products.manage',
  'inventory.adjust',
  'parties.manage',
  'expenses.manage',
  'cashbook.manage',
  'reports.view',
  'users.manage',
  'settings.manage',
] as const;

export const ROLE_PERMISSIONS: Record<UserRole, readonly PermissionKey[]> = {
  owner: [...PERMISSION_KEYS],
  admin: [...PERMISSION_KEYS],
  manager: [
    'sales.create',
    'sales.return',
    'purchases.manage',
    'products.manage',
    'inventory.adjust',
    'parties.manage',
    'expenses.manage',
    'cashbook.manage',
    'reports.view',
  ],
  cashier: [
    'sales.create',
    'sales.return',
    'parties.manage',
    'expenses.manage',
  ],
  staff: ['sales.create', 'products.manage'],
};

export function hasPermission(
  role: UserRole | null | undefined,
  permission: PermissionKey
): boolean {
  if (!role) {
    return false;
  }
  return ROLE_PERMISSIONS[role].includes(permission);
}
