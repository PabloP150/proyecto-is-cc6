import { CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import Button from './Button';

const DANGER_SX = {
  background: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)',
  '&:hover': {
    background: 'linear-gradient(135deg, #f87171 0%, #ef4444 100%)',
    boxShadow: '0 8px 24px 0 rgba(239, 68, 68, 0.6)',
  },
};

/**
 * Asks before an action that cannot be undone (delete a group, empty the trash...).
 * While `busy` it cannot be closed and the confirm button shows a spinner.
 */
function ConfirmDialog({ open, title, message, confirmLabel = 'Confirm', danger = true, busy = false, onConfirm, onClose }) {
  return (
    <Dialog
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-message"
      fullWidth
      maxWidth="xs"
      PaperProps={{ sx: { borderRadius: 3, border: '1px solid rgba(239, 68, 68, 0.2)', backdropFilter: 'blur(20px)' } }}
    >
      <DialogTitle id="confirm-dialog-title" sx={{ fontWeight: 600, fontSize: '1.25rem' }}>{title}</DialogTitle>
      <DialogContent>
        <DialogContentText id="confirm-dialog-message">{message}</DialogContentText>
      </DialogContent>
      <DialogActions sx={{ padding: 2, gap: 1 }}>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button
          variant="primary"
          onClick={onConfirm}
          disabled={busy}
          startIcon={busy ? <CircularProgress size={14} color="inherit" /> : null}
          sx={danger ? DANGER_SX : undefined}
        >
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default ConfirmDialog;
