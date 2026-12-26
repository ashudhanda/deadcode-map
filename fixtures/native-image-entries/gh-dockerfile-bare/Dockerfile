FROM ghcr.io/graalvm/native-image:latest
WORKDIR /app
COPY . .
RUN native-image -cp target/classes com.example.MyDto
