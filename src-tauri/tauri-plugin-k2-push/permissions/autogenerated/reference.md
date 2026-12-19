## Default Permission

Default permissions for the k2-push plugin: availability probe,
permission request, token fetch, launch-tap read, the notification
avatar cache (Communication Notifications), the app-icon badge
totals and their delivery diagnostics, clearing read notifications, the composer's attach
pickers (photo library, document picker), the pairing QR scanner, the native signed-approval screens (open a request by id; the Approver keys screen; neither takes bytes to sign nor returns a signature), the Face ID or passcode check before a permission is turned off (a yes or no only), the voice call's system UI, the Keychain copy of login tokens, the notification permission state and settings page, the share sheet's targets and suggestions, the phone's 12 or 24-hour clock (read only), and the event listener
plumbing for `tap`/`tokenRefresh`/`badgeTotals`.

#### This default permission set includes the following:

- `allow-is-available`
- `allow-request-permission`
- `allow-get-token`
- `allow-get-launch-tap`
- `allow-cache-avatars`
- `allow-set-server-totals`
- `allow-clear-server-totals`
- `allow-clear-delivered`
- `allow-get-badge-totals`
- `allow-get-badge-diagnostics`
- `allow-e2e-op`
- `allow-call-op`
- `allow-token-op`
- `allow-pick-media`
- `allow-pick-documents`
- `allow-scan-qr`
- `allow-approval-open`
- `allow-approver-keys`
- `allow-local-auth`
- `allow-notification-op`
- `allow-share-op`
- `allow-phone-clock`
- `allow-register-listener`
- `allow-remove-listener`

## Permission Table

<table>
<tr>
<th>Identifier</th>
<th>Description</th>
</tr>


<tr>
<td>

`k2-push:allow-approval-open`

</td>
<td>

Enables the approval_open command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-approval-open`

</td>
<td>

Denies the approval_open command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-approver-keys`

</td>
<td>

Enables the approver_keys command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-approver-keys`

</td>
<td>

Denies the approver_keys command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-cache-avatars`

</td>
<td>

Enables the cache_avatars command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-cache-avatars`

</td>
<td>

Denies the cache_avatars command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-call-op`

</td>
<td>

Enables the call_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-call-op`

</td>
<td>

Denies the call_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-clear-delivered`

</td>
<td>

Enables the clear_delivered command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-clear-delivered`

</td>
<td>

Denies the clear_delivered command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-clear-server-totals`

</td>
<td>

Enables the clear_server_totals command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-clear-server-totals`

</td>
<td>

Denies the clear_server_totals command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-e2e-op`

</td>
<td>

Enables the e2e_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-e2e-op`

</td>
<td>

Denies the e2e_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-get-badge-diagnostics`

</td>
<td>

Enables the get_badge_diagnostics command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-get-badge-diagnostics`

</td>
<td>

Denies the get_badge_diagnostics command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-get-badge-totals`

</td>
<td>

Enables the get_badge_totals command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-get-badge-totals`

</td>
<td>

Denies the get_badge_totals command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-get-launch-tap`

</td>
<td>

Enables the get_launch_tap command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-get-launch-tap`

</td>
<td>

Denies the get_launch_tap command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-get-token`

</td>
<td>

Enables the get_token command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-get-token`

</td>
<td>

Denies the get_token command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-is-available`

</td>
<td>

Enables the is_available command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-is-available`

</td>
<td>

Denies the is_available command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-local-auth`

</td>
<td>

Enables the local_auth command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-local-auth`

</td>
<td>

Denies the local_auth command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-notification-op`

</td>
<td>

Enables the notification_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-notification-op`

</td>
<td>

Denies the notification_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-phone-clock`

</td>
<td>

Enables the phone_clock command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-phone-clock`

</td>
<td>

Denies the phone_clock command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-pick-documents`

</td>
<td>

Enables the pick_documents command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-pick-documents`

</td>
<td>

Denies the pick_documents command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-pick-media`

</td>
<td>

Enables the pick_media command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-pick-media`

</td>
<td>

Denies the pick_media command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-register-listener`

</td>
<td>

Enables the register_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-register-listener`

</td>
<td>

Denies the register_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-remove-listener`

</td>
<td>

Enables the remove_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-remove-listener`

</td>
<td>

Denies the remove_listener command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-request-permission`

</td>
<td>

Enables the request_permission command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-request-permission`

</td>
<td>

Denies the request_permission command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-scan-qr`

</td>
<td>

Enables the scan_qr command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-scan-qr`

</td>
<td>

Denies the scan_qr command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-set-server-totals`

</td>
<td>

Enables the set_server_totals command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-set-server-totals`

</td>
<td>

Denies the set_server_totals command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-share-op`

</td>
<td>

Enables the share_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-share-op`

</td>
<td>

Denies the share_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:allow-token-op`

</td>
<td>

Enables the token_op command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`k2-push:deny-token-op`

</td>
<td>

Denies the token_op command without any pre-configured scope.

</td>
</tr>
</table>
