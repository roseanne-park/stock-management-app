FROM golang:1.23-alpine AS build
WORKDIR /app
COPY go.mod ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /stockroom ./cmd/server

FROM alpine:3.21
RUN adduser -D -H appuser
COPY --from=build /stockroom /usr/local/bin/stockroom
USER appuser
EXPOSE 8080
ENTRYPOINT ["stockroom"]
