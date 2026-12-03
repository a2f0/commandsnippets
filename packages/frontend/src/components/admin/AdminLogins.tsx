import Cancel from '@mui/icons-material/Cancel';
import {
  Box,
  Chip,
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Typography,
} from '@mui/material';
import React from 'react';

import {useTypedTranslation} from '../../i18n/hooks';
import {type AdminLogin, listLogins} from '../../lib/api/adminApi';
import {formatTimestamp} from '../../lib/formatTimestamp';
import {AdminLoadError} from './AdminLoadError';
import {pageGone, useAdminList} from './useAdminList';

const PAGE_SIZE = 25;

/** The account whose logins are shown; null shows everyone's. */
export interface AdminLoginsUser {
  id: string;
  username: string;
}

/** A provider by its name, or as the API names one this build does not know. */
function useProviderLabel() {
  const {t} = useTypedTranslation('admin');
  return (provider: string) => {
    switch (provider) {
      case 'github':
        return t('providerGithub');
      case 'google':
        return t('providerGoogle');
      default:
        return provider;
    }
  };
}

const LoginRow = ({login}: {login: AdminLogin}) => {
  const {t, i18n} = useTypedTranslation('admin');
  const providerLabel = useProviderLabel();
  const unknown = t('unknown');
  return (
    <TableRow id={`adminLogin${login.id}`}>
      <TableCell>{formatTimestamp(login.created, i18n.language)}</TableCell>
      <TableCell>{login.username}</TableCell>
      <TableCell>
        {providerLabel(login.provider)}
        {login.signup && (
          <Chip
            label={t('signup')}
            size="small"
            variant="outlined"
            sx={{ml: 1}}
          />
        )}
      </TableCell>
      <TableCell>{login.ip ?? unknown}</TableCell>
      <TableCell>{login.country ?? unknown}</TableCell>
      <TableCell sx={{maxWidth: 320}}>
        <Typography variant="body2" noWrap title={login.userAgent ?? undefined}>
          {login.userAgent ?? unknown}
        </Typography>
      </TableCell>
    </TableRow>
  );
};

interface IProps {
  user: AdminLoginsUser | null;
  /** Shows everyone's logins again. */
  onShowAll: () => void;
  onForbidden: () => void;
}

/**
 * Logins, newest first: everyone's, or one account's. A new `user` needs a
 * new instance (a `key`): the list loads its first request's filter.
 */
const AdminLogins = ({user, onShowAll, onForbidden}: IProps) => {
  const {t} = useTypedTranslation('admin');
  const {t: tCommon} = useTypedTranslation('common');
  const {request, setRequest, page, loading, loadFailed, reload} = useAdminList(
    {userId: user?.id ?? null, page: 1, pageSize: PAGE_SIZE},
    // A deleted account takes its logins, and can empty the last page.
    {
      load: listLogins,
      onForbidden,
      failure: 'Loading logins',
      fallback: pageGone,
    }
  );

  return (
    <Box id="adminLogins">
      {user !== null && (
        <Chip
          id="adminLoginsFilter"
          label={t('loginsOf', {username: user.username})}
          onDelete={onShowAll}
          deleteIcon={
            <Cancel id="adminLoginsShowAll" titleAccess={t('showAllLogins')} />
          }
          sx={{mb: 2}}
        />
      )}
      {loadFailed && <AdminLoadError id="adminLoginsError" onRetry={reload} />}
      <Box sx={{height: 4}}>
        {loading && <LinearProgress aria-label={tCommon('loading')} />}
      </Box>
      <TableContainer>
        <Table size="small" aria-label={t('loginsTab')}>
          <TableHead>
            <TableRow>
              <TableCell>{t('columnWhen')}</TableCell>
              <TableCell>{t('columnUser')}</TableCell>
              <TableCell>{t('columnProvider')}</TableCell>
              <TableCell>{t('columnIpAddress')}</TableCell>
              <TableCell>{t('columnCountry')}</TableCell>
              <TableCell>{t('columnBrowser')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {page?.items.map(login => (
              <LoginRow key={login.id} login={login} />
            ))}
            {page !== null && page.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} id="adminNoLogins">
                  {t('noLogins')}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
      {page !== null && (
        <TablePagination
          component="div"
          count={page.count}
          page={request.page - 1}
          rowsPerPage={PAGE_SIZE}
          rowsPerPageOptions={[PAGE_SIZE]}
          onPageChange={(_event, next) =>
            setRequest(current => ({...current, page: next + 1}))
          }
          labelDisplayedRows={({from, to, count}) =>
            t('displayedRows', {from, to, count})
          }
        />
      )}
    </Box>
  );
};

const memoizedAdminLogins = React.memo(AdminLogins);

export {memoizedAdminLogins as AdminLogins};
