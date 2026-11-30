FROM golang:1.27.4 AS build

WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 go build \
    -trimpath \
    -ldflags="-s -w" \
    -o /out/go-gateway .

FROM gcr.io/distroless/static-debian13:nonroot

WORKDIR /app

COPY --from=build /out/go-gateway /app/go-gateway

COPY --chmod=0444 certs/rds-global-bundle.pem /app/rds-global-bundle.pem

ENV GIN_MODE=release

EXPOSE 8080

ENTRYPOINT ["/app/go-gateway"]