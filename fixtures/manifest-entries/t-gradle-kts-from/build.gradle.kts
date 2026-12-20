plugins { java }

tasks.jar {
    manifest {
        from("config/MANIFEST.MF")
    }
}
