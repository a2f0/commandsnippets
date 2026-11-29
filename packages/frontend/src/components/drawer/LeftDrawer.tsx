import {Drawer} from '@mui/material';
import React from 'react';
import {SIDEBAR_WIDTH} from '../../lib/sidebarWidth';
import {TagListWrapper} from '../tags/TagListWrapper';
import {TagSidebarResizer} from './TagSidebarResizer';

const LeftDrawer = () => (
  <Drawer
    anchor="left"
    variant="permanent"
    sx={{width: SIDEBAR_WIDTH, flexShrink: 0}}
    slotProps={{paper: {id: 'tagSidebar', sx: {width: SIDEBAR_WIDTH}}}}
  >
    <TagListWrapper />
    <TagSidebarResizer />
  </Drawer>
);

const memoizedLeftDrawer = React.memo(LeftDrawer);

export {memoizedLeftDrawer as LeftDrawer};
