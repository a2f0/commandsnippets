import React from 'react';
import {useTypedTranslation} from '../../../i18n/hooks';
import {useAppState} from '../../../lib/state/appState';
import {CheckedMenuItem} from '../../CheckedMenuItem';

interface IProps {
  onClose: () => void;
}

const ShowTagCounts = ({onClose}: IProps) => {
  const showTagCounts = useAppState(state => state.showTagCounts);
  const {t} = useTypedTranslation('menu');

  return (
    <CheckedMenuItem
      id="view-menu-show-tag-counts"
      checked={showTagCounts}
      onClick={() => {
        useAppState.getState().setShowTagCounts(!showTagCounts);
        onClose();
      }}
    >
      {t('showTagCounts')}
    </CheckedMenuItem>
  );
};

const memoizedShowTagCounts = React.memo(ShowTagCounts);

export {memoizedShowTagCounts as ShowTagCounts};
