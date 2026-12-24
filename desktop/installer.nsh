; An update removes the old version one file at a time, and keeps each until the end in case it has
; to go back. The backend has thousands: move its folder in one step instead. When that is not
; possible, for example because a file is in use, the usual way follows.
!macro customUnInstall
  ${if} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install\resources"
    Rename "$INSTDIR\resources\backend" "$PLUGINSDIR\old-install\resources\backend"
    ClearErrors
  ${endif}
!macroend
