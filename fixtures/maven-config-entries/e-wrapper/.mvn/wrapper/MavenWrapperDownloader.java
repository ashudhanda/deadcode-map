import java.io.File;

public class MavenWrapperDownloader {
    public static void main(String[] args) {
        download(args[0], args[1]);
    }

    private static void download(String url, String dest) {
        System.out.println(url + " -> " + new File(dest).getName());
    }

    private static void deadHelper() {
        System.out.println("dead");
    }
}
