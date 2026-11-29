import React from 'react';
import {type MenuKeys, useTypedTranslation} from '../../../i18n/hooks';
import {useAppState} from '../../../lib/state/appState';
import {CheckedMenuItem} from '../../CheckedMenuItem';

type ThemeName = 'lightTheme' | 'darkTheme';

const THEMES: Record<ThemeName, {id: string; label: MenuKeys}> = {
  lightTheme: {id: 'view-menu-light-theme', label: 'lightMode'},
  darkTheme: {id: 'view-menu-dark-theme', label: 'darkMode'},
};

interface IProps {
  themeName: ThemeName;
  onClose: () => void;
}

/** View > Light Mode or Dark Mode: checked while it is the theme. */
const ThemeMenuItem = ({themeName, onClose}: IProps) => {
  const {t} = useTypedTranslation('menu');
  const selected = useAppState(state => state.selectedTheme === themeName);
  const {id, label} = THEMES[themeName];

  return (
    <CheckedMenuItem
      id={id}
      checked={selected}
      onClick={() => {
        onClose();
        useAppState.getState().setSelectedTheme(themeName);
      }}
    >
      {t(label)}
    </CheckedMenuItem>
  );
};

const memoizedThemeMenuItem = React.memo(ThemeMenuItem);

export {memoizedThemeMenuItem as ThemeMenuItem};
