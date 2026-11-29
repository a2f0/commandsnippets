import React from 'react';
import {useTypedTranslation} from '../../i18n/hooks';
import {useAppState} from '../../lib/state/appState';
import {StyledMenu} from '../StyledMenu';
import {StyledMenuItem} from '../StyledMenuItem';
import {DataVersions} from './menuItems/DataVersions';
import {ExportBackup} from './menuItems/ExportBackup';
import {Logout} from './menuItems/Logout';
import {RestoreBackup} from './menuItems/RestoreBackup';

interface IProps {
  onClose: () => void;
  anchorEl: HTMLElement | null;
  /** New Tag and New Entry need the entries page's editors. */
  entriesPage: boolean;
  /** Another user's data, which nothing here changes, exports or restores. */
  readOnly: boolean;
}

const FileMenu = ({onClose, anchorEl, entriesPage, readOnly}: IProps) => {
  const {t} = useTypedTranslation('menu');

  return (
    <StyledMenu
      id="file-menu"
      anchorEl={anchorEl}
      open={Boolean(anchorEl)}
      onClose={onClose}
    >
      {entriesPage && !readOnly && (
        <StyledMenuItem
          id="file-menu-new-tag"
          onClick={() => {
            onClose();
            useAppState.getState().setTagNew('top');
          }}
        >
          {t('newTag')}
        </StyledMenuItem>
      )}
      {entriesPage && !readOnly && (
        <StyledMenuItem
          id="file-menu-new-entry"
          onClick={() => {
            onClose();
            useAppState.getState().setEntryNew('textEntry-top');
          }}
        >
          {t('newEntry')}
        </StyledMenuItem>
      )}
      {/* Of the signed-in user's data: on another user's, it would read as theirs. */}
      {!readOnly && <ExportBackup onClose={onClose} />}
      {!readOnly && <RestoreBackup onClose={onClose} />}
      {!readOnly && <DataVersions onClose={onClose} />}
      <Logout onClose={onClose} />
    </StyledMenu>
  );
};

const memoizedFileMenu = React.memo(FileMenu);

export {memoizedFileMenu as FileMenu};
