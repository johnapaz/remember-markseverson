# Contributor editing

Visitors do not need an account to add content. After contributing, they can use
**Edit your additions · Sign in with email**. A dedicated Cloudflare Access
application with a one-time PIN identity provider verifies email addresses. A
separate audience is required; contributor sessions can never authorize admin
operations. Visitors sign in from the same browser where they originally
contributed and save only their own items; that links each item to their verified
email. Once linked, the same email can edit it from another device. Imported
photos and entries hidden by an administrator cannot be claimed or edited.
Photo captions, associated stories, guestbook notes and song details can be edited;
photo files cannot be replaced. Email is represented internally by a keyed hash.

Existing submissions do not contain email addresses. They can only be initially
linked from the original browser with its existing private visitor identifier.
A person who lost the browser identifier must ask the site administrator for help.
On a shared device only claim items you personally contributed.

## Production activation
- Apply migration 0003 to the canonical database, not the retired legacy backend.
- Use a dedicated Access application for markseverson.net/my-contributions and its
  subpaths. Select only the existing one-time PIN provider. This requires a
  scoped Allow policy for contributors, not an expansion of administrator access.
- Confirm available Zero Trust seats with the owner before enabling visitor
  sign-in. Do not purchase additional seats. Each authenticated user consumes a
  seat, shared with the rest of the owner's Zero Trust account.
- Configure CONTRIBUTOR_ACCESS_AUD from this application, never ACCESS_AUD.
  If unset, navigation is not shown and the endpoint fails closed.
- Verify an unauthenticated request is challenged, then test with a consenting
  contributor account and the owner; verify editing and moderation boundaries.
- Production currently includes separately deployed features; reconcile them
  before redeploying main. Never overwrite active memorial changes during service.
