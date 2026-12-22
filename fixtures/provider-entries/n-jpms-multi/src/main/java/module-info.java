module com.example.app {
  exports com.example;
  provides com.example.Api with com.example.Provider, com.example.Dead;
}
