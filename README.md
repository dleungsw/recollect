# Recollect photo viewer

Static page that shows a photo shared by tapping a Recollect e-ink camera with your phone.

**Privacy:** the photo travels inside the link's `#fragment`, which browsers never send to any
server. This page decodes it on your phone. It has no backend, no analytics and no third-party code, and its
Content-Security-Policy forbids it from making any network request (`connect-src 'none'`).
The whole thing is the three files in this repo: read them.
