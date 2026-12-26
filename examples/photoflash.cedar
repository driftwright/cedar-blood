// PhotoFlash authorization policy set (Cedar 4.x).
// Demonstrates annotations, permit/forbid, `is ... in` scopes, `when`/`unless`,
// `has` (including extended attribute paths), `like`, `ip(...)`, and `decimal(...)`.

// 1. Photo owners have full view/edit/delete access to their own photos.
@id("owner-full-access")
permit (
    principal is PhotoFlash::User,
    action in [
        PhotoFlash::Action::"viewPhoto",
        PhotoFlash::Action::"editPhoto",
        PhotoFlash::Action::"deletePhoto",
    ],
    resource is PhotoFlash::Photo
)
when { resource.owner == principal };

// 2. Photographers may view high-quality JPEG/PNG images in the public showcase album.
@id("public-showcase-view")
@audit
permit (
    principal is PhotoFlash::User in PhotoFlash::UserGroup::"photographers",
    action == PhotoFlash::Action::"viewPhoto",
    resource is PhotoFlash::Photo in PhotoFlash::Album::"public_showcase"
)
when {
    (resource.filename like "*.jpg" || resource.filename like "*.png") &&
    context has quality_score &&
    context.quality_score.greaterThanOrEqual(decimal("0.80"))
};

// 3. Users explicitly listed in a photo's optional `sharedWith` set may view it.
@id("shared-photo-view")
permit (
    principal is PhotoFlash::User,
    action == PhotoFlash::Action::"viewPhoto",
    resource is PhotoFlash::Photo
)
when {
    resource has sharedWith &&
    resource.sharedWith.contains(principal)
};

// 4. Uploads from the corporate 10.0.0.0/8 network allow JPEG/PNG up to 10MB,
//    or RAW up to 100MB for AVTeam members.
@id("corporate-upload")
permit (
    principal is PhotoFlash::User,
    action == PhotoFlash::Action::"uploadPhoto",
    resource is PhotoFlash::Album
)
when {
    context has network &&
    context.network.source_ip.isInRange(ip("10.0.0.0/8"))
}
when {
    (["JPEG", "PNG"].contains(context.filetype) && context.filesize_mb <= 10) ||
    (context.filetype == "RAW" &&
     context.filesize_mb <= 100 &&
     principal in PhotoFlash::UserGroup::"AVTeam")
};

// 5. Private photos cannot be accessed except by the photo owner or account admins.
@id("private-photo-forbid")
@advice("Only the photo owner or account admins may access private photos.")
forbid (
    principal,
    action,
    resource is PhotoFlash::Photo
)
when { resource.private }
unless {
    resource.owner == principal ||
    (resource has account.admins && resource.account.admins.contains(principal))
};

// 6. Deny unauthenticated requests, suspended users, or loopback/multicast source IPs.
@id("require-auth-and-valid-source")
forbid (
    principal is PhotoFlash::User,
    action,
    resource
)
unless {
    context.network.authenticated &&
    !principal.suspended &&
    !(context.network.source_ip.isLoopback()) &&
    !(context.network.source_ip.isMulticast())
};
