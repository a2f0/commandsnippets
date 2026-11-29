import {Drawer} from '@mui/material';
import React from 'react';

const RightDrawer = () => <Drawer anchor="right" variant="permanent" />;
const memoizedRightDrawer = React.memo(RightDrawer);

export {memoizedRightDrawer as RightDrawer};
