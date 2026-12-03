import {Typography} from '@mui/material';
import React from 'react';

import {useTypedTranslation} from '../../i18n/hooks';
import type {AdminUser} from '../../lib/api/adminApi';
import {type IMouse, initialMouse} from '../../lib/shared';
import {StyledMenuItem} from '../../menu/StyledMenuItem';
import {ContextMenu} from '../ContextMenu';

/** A change to the account, which staff confirm first. */
export type AdminUserChange =
  | 'deactivate'
  | 'reactivate'
  | 'markForDeletion'
  | 'unmarkForDeletion';

/**
 * A change, reading the user's data (read-only, on their page), or their
 * logins (on the Logins tab).
 */
export type AdminUserAction = 'viewData' | 'viewLogins' | AdminUserChange;

const MENU_ITEM_IDS: Record<AdminUserAction, string> = {
  viewData: 'adminUserMenuViewData',
  viewLogins: 'adminUserMenuViewLogins',
  deactivate: 'adminUserMenuDeactivate',
  reactivate: 'adminUserMenuReactivate',
  markForDeletion: 'adminUserMenuMarkForDeletion',
  unmarkForDeletion: 'adminUserMenuUnmarkForDeletion',
};

/**
 * What staff can do with `user`: read their data and logins, and change the
 * account. An account marked for deletion stays deactivated, so it can only
 * be unmarked.
 */
function actionsFor(user: AdminUser): AdminUserAction[] {
  if (user.dateMarkedForDeletion !== null) {
    return ['viewData', 'viewLogins', 'unmarkForDeletion'];
  }
  return [
    'viewData',
    'viewLogins',
    user.isActive ? 'deactivate' : 'reactivate',
    'markForDeletion',
  ];
}

/** Says why staff cannot change their own account. */
const SELF_NOTE_ID = 'adminUserMenuSelfNote';

/** Changes the server refuses for one's own account. */
const isChange = (action: AdminUserAction): action is AdminUserChange =>
  action !== 'viewData' && action !== 'viewLogins';

interface IProps {
  /** The user the menu is for; kept while it closes, so its items stay. */
  user: AdminUser | null;
  /**
   * The signed-in staff member's username: on their own account the menu
   * still reads their data and logins, but it cannot change the account.
   */
  currentUsername: string | null;
  /** Where it opens; `initialMouse` closes it. */
  mouse: IMouse;
  onClose: () => void;
  onAction: (user: AdminUser, action: AdminUserAction) => void;
}

/** A row's menu on the admin users table: its ⋮ button, or a right-click. */
const AdminUserContextMenu = ({
  user,
  currentUsername,
  mouse,
  onClose,
  onAction,
}: IProps) => {
  const {t} = useTypedTranslation('admin');
  const isSelf = user !== null && user.username === currentUsername;

  return (
    <ContextMenu
      id="adminUserMenu"
      mouse={user === null ? initialMouse : mouse}
      onClose={onClose}
    >
      {user !== null &&
        actionsFor(user).map(action => {
          const blocked = isSelf && isChange(action);
          return (
            <StyledMenuItem
              key={action}
              id={MENU_ITEM_IDS[action]}
              disabled={blocked}
              describedBy={blocked ? SELF_NOTE_ID : undefined}
              onClick={() => {
                onClose();
                onAction(user, action);
              }}
            >
              {t(action)}
            </StyledMenuItem>
          );
        })}
      {isSelf && (
        <Typography
          id={SELF_NOTE_ID}
          component="li"
          role="presentation"
          variant="caption"
          color="text.secondary"
          sx={{display: 'block', px: 2, py: 0.5, maxWidth: 240}}
        >
          {t('cannotChangeSelf')}
        </Typography>
      )}
    </ContextMenu>
  );
};

const memoizedAdminUserContextMenu = React.memo(AdminUserContextMenu);

export {memoizedAdminUserContextMenu as AdminUserContextMenu};
