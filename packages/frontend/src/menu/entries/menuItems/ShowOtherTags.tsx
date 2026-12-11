import React from 'react';
import {useTypedTranslation} from '../../../i18n/hooks';
import {useAppState} from '../../../lib/state/appState';
import {CheckedMenuItem} from '../../CheckedMenuItem';

interface IProps {
  onClose: () => void;
}

/**
 * Entries > Show Other Tags: whether each entry shows its tags under it,
 * all but the tag the list shows.
 */
const ShowOtherTags = ({onClose}: IProps) => {
  const showOtherTags = useAppState(state => state.showOtherTags);
  const {t} = useTypedTranslation('menu');

  return (
    <CheckedMenuItem
      id="entries-menu-show-other-tags"
      checked={showOtherTags}
      onClick={() => {
        useAppState.getState().setShowOtherTags(!showOtherTags);
        onClose();
      }}
    >
      {t('showOtherTags')}
    </CheckedMenuItem>
  );
};

const memoizedShowOtherTags = React.memo(ShowOtherTags);

export {memoizedShowOtherTags as ShowOtherTags};
