'use client';

import { useSnackbar } from 'notistack';
import { useEffect } from 'react';
import { setSnackbarRef } from '@/utils/toast';

// This component sets up the toast utility to work outside of React components
export function SnackbarConfigurator() {
  const { enqueueSnackbar } = useSnackbar();

  useEffect(() => {
    setSnackbarRef(enqueueSnackbar);
  }, [enqueueSnackbar]);

  return null;
}
