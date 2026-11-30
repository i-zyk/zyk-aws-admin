package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const queryTimeout = 5 * time.Second

type record struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"created_at"`
}

type application struct {
	db *pgxpool.Pool
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return errors.New("请设置 DATABASE_URL")
	}

	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return errors.New("DATABASE_URL 格式不正确")
	}
	config.MaxConns = 5
	config.ConnConfig.ConnectTimeout = queryTimeout

	pool, err := pgxpool.NewWithConfig(context.Background(), config)
	if err != nil {
		return fmt.Errorf("创建数据库连接池失败: %w", err)
	}
	defer pool.Close()

	ctx, cancel := context.WithTimeout(context.Background(), queryTimeout)
	err = pool.Ping(ctx)
	cancel()
	if err != nil {
		return fmt.Errorf("数据库连接失败: %w", err)
	}

	log.Print("数据库连接成功")

	app := application{db: pool}
	router := gin.Default()

	if err := router.SetTrustedProxies(nil); err != nil {
		return err
	}

	router.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"status":  "ok",
			"service": "go-gateway",
		})
	})
	router.GET("/ready", app.ready)
	router.POST("/records", app.createRecord)
	router.GET("/records/:id", app.getRecord)

	server := &http.Server{
		Addr:              ":8080",
		Handler:           router,
		ReadHeaderTimeout: queryTimeout,
	}
	return server.ListenAndServe()
}

func (app application) ready(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), queryTimeout)
	defer cancel()

	if err := app.db.Ping(ctx); err != nil {
		log.Printf("数据库健康检查失败: %v", err)
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"status": "unavailable",
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

func (app application) createRecord(c *gin.Context) {
	var input struct {
		Name string `json:"name"`
	}

	if err := c.ShouldBindJSON(&input); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": "请提交包含 name 字符串的 JSON",
		})
		return
	}

	name := strings.TrimSpace(input.Name)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": "name 去除首尾空白后须为 1～100 个字符",
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), queryTimeout)
	defer cancel()

	var item record
	err := app.db.QueryRow(ctx, `
		INSERT INTO go_gateway.records (name)
		VALUES ($1)
		RETURNING id, name, created_at
	`, name).Scan(&item.ID, &item.Name, &item.CreatedAt)

	if err != nil {
		log.Printf("插入记录失败: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "插入记录失败",
		})
		return
	}

	c.JSON(http.StatusCreated, item)
}

func (app application) getRecord(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": "id 必须是正整数",
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), queryTimeout)
	defer cancel()

	var item record
	err = app.db.QueryRow(ctx, `
		SELECT id, name, created_at
		FROM go_gateway.records
		WHERE id = $1
	`, id).Scan(&item.ID, &item.Name, &item.CreatedAt)

	if errors.Is(err, pgx.ErrNoRows) {
		c.JSON(http.StatusNotFound, gin.H{
			"error": "记录不存在",
		})
		return
	}
	if err != nil {
		log.Printf("查询记录失败: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "查询记录失败",
		})
		return
	}

	c.JSON(http.StatusOK, item)
}
