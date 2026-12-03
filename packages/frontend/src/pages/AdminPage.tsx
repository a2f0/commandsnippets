import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import React, {useCallback, useState} from 'react';
import {AppHeader} from '../components/AppHeader';
import {AdminAuditLog} from '../components/admin/AdminAuditLog';
import {
  AdminLogins,
  type AdminLoginsUser,
} from '../components/admin/AdminLogins';
import {AdminUsers} from '../components/admin/AdminUsers';
import {useStaffAccess} from '../components/admin/useStaffAccess';
import {useTypedTranslation} from '../i18n/hooks';

/** The tab shown, and the logins tab's account (null: everyone's). */
type AdminView =
  | {tab: 'users'}
  | {tab: 'auditLog'}
  | {tab: 'logins'; user: AdminLoginsUser | null};

type AdminTab = AdminView['tab'];

/** A tab as chosen from the tab bar: the logins tab shows everyone's. */
const viewOf = (tab: AdminTab): AdminView =>
  tab === 'logins' ? {tab, user: null} : {tab};

/** The users, the audit log and the logins, a tab each. */
const AdminTabs = ({
  view,
  setView,
  loggedInUser,
  forbid,
}: {
  view: AdminView;
  setView: (view: AdminView) => void;
  loggedInUser: string | null;
  forbid: () => void;
}) => {
  const {t} = useTypedTranslation('admin');
  const viewLogins = useCallback(
    (user: AdminLoginsUser) =>
      setView({tab: 'logins', user: {id: user.id, username: user.username}}),
    [setView]
  );
  const showAllLogins = useCallback(
    () => setView({tab: 'logins', user: null}),
    [setView]
  );
  return (
    <>
      <Tabs
        value={view.tab}
        onChange={(_event, value: AdminTab) => setView(viewOf(value))}
        sx={{mb: 2}}
      >
        <Tab id="adminUsersTab" value="users" label={t('usersTab')} />
        <Tab id="adminAuditLogTab" value="auditLog" label={t('auditLogTab')} />
        <Tab id="adminLoginsTab" value="logins" label={t('loginsTab')} />
      </Tabs>
      {view.tab === 'users' && (
        <AdminUsers
          key={loggedInUser}
          currentUsername={loggedInUser}
          onForbidden={forbid}
          onViewLogins={viewLogins}
        />
      )}
      {view.tab === 'auditLog' && (
        <AdminAuditLog key={loggedInUser} onForbidden={forbid} />
      )}
      {view.tab === 'logins' && (
        <AdminLogins
          // A new account (or the viewer's) loads its own first page.
          key={`${loggedInUser}:${view.user?.id ?? ''}`}
          user={view.user}
          onShowAll={showAllLogins}
          onForbidden={forbid}
        />
      )}
    </>
  );
};

/** `/admin`, for staff. */
const AdminPage = () => {
  const {t} = useTypedTranslation('admin');
  const {t: tCommon} = useTypedTranslation('common');
  const {access, loggedInUser, retry, forbid} = useStaffAccess();
  const [view, setView] = useState<AdminView>({tab: 'users'});

  return (
    <Box sx={{display: 'flex', flexDirection: 'column', minHeight: '100vh'}}>
      <AppHeader entriesPage={false} />
      <Box component="main" id="adminPage" sx={{flex: 1, p: 3}}>
        <Typography variant="h1" sx={{fontSize: '1.75rem', mb: 2}}>
          {t('title')}
        </Typography>
        {access === 'checking' && (
          <CircularProgress
            id="adminPageLoading"
            aria-label={tCommon('loading')}
          />
        )}
        {access === 'forbidden' && (
          <Alert id="adminPageForbidden" severity="warning">
            {t('forbidden')}
          </Alert>
        )}
        {access === 'error' && (
          <Alert
            id="adminPageError"
            severity="error"
            action={
              <Button id="adminPageRetry" color="inherit" onClick={retry}>
                {t('retry')}
              </Button>
            }
          >
            {t('loadError')}
          </Alert>
        )}
        {access === 'staff' && (
          <AdminTabs
            view={view}
            setView={setView}
            loggedInUser={loggedInUser}
            forbid={forbid}
          />
        )}
      </Box>
    </Box>
  );
};

const memoizedAdminPage = React.memo(AdminPage);

export {memoizedAdminPage as AdminPage};
